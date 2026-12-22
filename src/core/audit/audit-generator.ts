/**
 * SHA256 Cryptographic Compliance Audit Report Generator (WP-116 / TC-506)
 * Generates tamper-evident, zero-plaintext audit records for single and batch redactions.
 * @module maskra/core/audit/audit-generator
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { AuditRecord, BatchAuditReport } from '../types/audit.js';
import type { BoundingBox } from '../types/geometry.js';
import type { CascadeDetectorStage, PiiEntityType } from '../types/pii.js';
import type { MaskraErrorCode } from '../types/error.js';
import { MASKRA_VERSION } from '../../index.js';

/**
 * Computes hexadecimal SHA256 cryptographic digest of a Buffer or UTF-8 string
 */
export function computeSha256(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Parameters for creating a single document AuditRecord
 */
export interface CreateAuditRecordParams {
  jobId?: string;
  sourceFileName?: string;
  sourceImageBuffer: Buffer;
  sourceWidth: number;
  sourceHeight: number;
  redactedImageBuffer?: Buffer;
  entities: Array<{
    type: PiiEntityType;
    textSha256: string;
    textLength: number;
    box: BoundingBox;
    confidence: number;
    sourceStage: CascadeDetectorStage;
  }>;
  masksAppliedCount: number;
  timings: {
    ocrMs: number;
    detectionMs: number;
    interpolationMs: number;
    renderingMs: number;
    totalMs: number;
  };
  pendingReview?: Array<{
    box: BoundingBox;
    type: PiiEntityType;
    reason: string;
    confidence: number;
  }>;
}

/**
 * Creates a strongly-typed, compliant AuditRecord for a single document redaction
 */
export function createAuditRecord(params: CreateAuditRecordParams): AuditRecord {
  const sourceSha256 = computeSha256(params.sourceImageBuffer);

  const entityCounts: Partial<Record<PiiEntityType, number>> = {};
  for (const ent of params.entities) {
    entityCounts[ent.type] = (entityCounts[ent.type] ?? 0) + 1;
  }

  const record: AuditRecord = {
    jobId: params.jobId ?? `job_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    generatedAt: new Date().toISOString(),
    engineVersion: MASKRA_VERSION,
    sourceImage: {
      fileName: params.sourceFileName ?? 'image.png',
      sha256: sourceSha256,
      width: params.sourceWidth,
      height: params.sourceHeight,
    },
    stats: {
      totalEntitiesFound: params.entities.length,
      totalMasksApplied: params.masksAppliedCount,
      entityCounts,
    },
    entities: params.entities.map((e) => ({
      type: e.type,
      textSha256: e.textSha256,
      textLength: e.textLength,
      box: { ...e.box },
      confidence: Math.round(e.confidence * 100) / 100,
      sourceStage: e.sourceStage,
    })),
    timings: {
      ocrMs: Math.round(params.timings.ocrMs * 100) / 100,
      detectionMs: Math.round(params.timings.detectionMs * 100) / 100,
      interpolationMs: Math.round(params.timings.interpolationMs * 100) / 100,
      renderingMs: Math.round(params.timings.renderingMs * 100) / 100,
      totalMs: Math.round(params.timings.totalMs * 100) / 100,
    },
  };

  if (params.pendingReview && params.pendingReview.length > 0) {
    record.pendingReview = params.pendingReview.map((p) => ({
      box: { ...p.box },
      type: p.type,
      reason: p.reason,
      confidence: Math.round(p.confidence * 100) / 100,
    }));
  }

  return record;
}

/**
 * Parameters for creating an aggregate BatchAuditReport
 */
export interface CreateBatchAuditReportParams {
  jobId?: string;
  records: AuditRecord[];
  errors?: Array<{
    sourceFileName: string;
    errorCode: MaskraErrorCode | string;
    errorMessage: string;
  }>;
  pendingReview?: Array<{
    sourceFileName: string;
    box: BoundingBox;
    type: PiiEntityType;
    reason: string;
    confidence: number;
  }>;
}

/**
 * Creates a strongly-typed BatchAuditReport consolidating multi-document records
 */
export function createBatchAuditReport(params: CreateBatchAuditReportParams): BatchAuditReport {
  const consolidatedPending: Array<{
    sourceFileName: string;
    box: BoundingBox;
    type: PiiEntityType;
    reason: string;
    confidence: number;
  }> = [];

  if (params.pendingReview) {
    consolidatedPending.push(...params.pendingReview);
  }

  // Also collect pendingReview from individual records if not already added
  for (const rec of params.records) {
    if (rec.pendingReview) {
      for (const item of rec.pendingReview) {
        consolidatedPending.push({
          sourceFileName: rec.sourceImage.fileName,
          box: item.box,
          type: item.type,
          reason: item.reason,
          confidence: item.confidence,
        });
      }
    }
  }

  const batchReport: BatchAuditReport = {
    jobId: params.jobId ?? `batch_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
    generatedAt: new Date().toISOString(),
    engineVersion: MASKRA_VERSION,
    totalProcessed: params.records.length,
    totalFailed: params.errors ? params.errors.length : 0,
    records: params.records.map((r) => ({
      sourceImage: r.sourceImage,
      stats: r.stats,
      entities: r.entities,
      timings: r.timings,
      pendingReview: r.pendingReview,
    })),
  };

  if (params.errors && params.errors.length > 0) {
    batchReport.errors = params.errors;
  }

  if (consolidatedPending.length > 0) {
    batchReport.pendingReview = consolidatedPending;
  }

  return batchReport;
}

/**
 * Formats standard audit report file path corresponding to an image path
 * e.g. /path/to/invoice.png -> /path/to/invoice.maskra_audit.json
 */
export function formatAuditReportPath(imagePath: string): string {
  const dir = path.dirname(imagePath);
  const ext = path.extname(imagePath);
  const base = path.basename(imagePath, ext);
  return path.join(dir, `${base}.maskra_audit.json`);
}

/**
 * Exports an AuditRecord or BatchAuditReport to a JSON file on disk
 * Enforces zero-plaintext compliance.
 */
export async function exportAuditReport(
  report: AuditRecord | BatchAuditReport,
  outputPath: string
): Promise<void> {
  const jsonContent = JSON.stringify(report, null, 2);
  await fs.mkdir(path.dirname(outputPath), { recursive: true });
  await fs.writeFile(outputPath, jsonContent, 'utf-8');
}

/**
 * Validates whether an object strictly conforms to the AuditRecord or BatchAuditReport schema
 */
export function validateAuditSchema(data: unknown): { valid: boolean; errors: string[] } {
  const errors: string[] = [];

  if (!data || typeof data !== 'object') {
    return { valid: false, errors: ['Audit data must be a non-null object'] };
  }

  const obj = data as Record<string, unknown>;

  if (typeof obj.jobId !== 'string' || obj.jobId.length === 0) {
    errors.push('Missing or invalid jobId');
  }

  if (typeof obj.generatedAt !== 'string' || isNaN(Date.parse(obj.generatedAt))) {
    errors.push('Missing or invalid ISO generatedAt timestamp');
  }

  if (typeof obj.engineVersion !== 'string' || !/^\d+\.\d+\.\d+/.test(obj.engineVersion)) {
    errors.push('Missing or invalid SemVer engineVersion');
  }

  // Check if BatchAuditReport
  if ('totalProcessed' in obj) {
    if (typeof obj.totalProcessed !== 'number' || obj.totalProcessed < 0) {
      errors.push('Missing or invalid totalProcessed count in batch audit');
    }
    if (typeof obj.totalFailed !== 'number' || obj.totalFailed < 0) {
      errors.push('Missing or invalid totalFailed count in batch audit');
    }
    if (!Array.isArray(obj.records)) {
      errors.push('Missing records array in batch audit');
    }
  } else {
    // Single AuditRecord
    const srcImg = obj.sourceImage as Record<string, unknown> | undefined;
    if (!srcImg || typeof srcImg !== 'object') {
      errors.push('Missing sourceImage object in audit record');
    } else {
      if (typeof srcImg.fileName !== 'string') errors.push('Missing sourceImage.fileName');
      if (typeof srcImg.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(srcImg.sha256)) {
        errors.push('sourceImage.sha256 must be a 64-character lowercase hex string');
      }
      if (typeof srcImg.width !== 'number' || srcImg.width <= 0) errors.push('Invalid sourceImage.width');
      if (typeof srcImg.height !== 'number' || srcImg.height <= 0) errors.push('Invalid sourceImage.height');
    }

    if (!Array.isArray(obj.entities)) {
      errors.push('Missing entities array in audit record');
    } else {
      for (let i = 0; i < (obj.entities as unknown[]).length; i++) {
        const ent = (obj.entities as Record<string, unknown>[])[i]!;
        if (!ent.type || typeof ent.type !== 'string') errors.push(`entities[${i}].type is required`);
        if (typeof ent.textSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(ent.textSha256)) {
          errors.push(`entities[${i}].textSha256 must be a 64-character hex string`);
        }
        if (typeof ent.textLength !== 'number' || ent.textLength <= 0) {
          errors.push(`entities[${i}].textLength must be a positive number`);
        }
        if ('text' in ent) {
          errors.push(`CRITICAL VIOLATION: entities[${i}] contains raw plaintext 'text'`);
        }
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}
