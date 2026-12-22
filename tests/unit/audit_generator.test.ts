/**
 * Unit & Integration Acceptance Tests for SHA256 Compliance Audit Generator (WP-116 / TC-506)
 * @module tests/unit/audit_generator.test
 */

import { describe, it, expect, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import {
  computeSha256,
  createAuditRecord,
  createBatchAuditReport,
  formatAuditReportPath,
  exportAuditReport,
  validateAuditSchema,
} from '../../src/core/audit/audit-generator.js';
import { PiiEntityType } from '../../src/core/types/pii.js';
import { MaskraErrorCode } from '../../src/core/types/error.js';

describe('WP-116 SHA256 Cryptographic Audit Generator (TC-506)', () => {
  const tempDir = path.join(os.tmpdir(), `maskra_audit_test_${Date.now()}`);

  afterAll(async () => {
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  });

  it('WP-116.2: should compute valid 64-character lowercase SHA256 hash', () => {
    const testBuffer = Buffer.from('Maskra Compliance Test 2026');
    const hash = computeSha256(testBuffer);

    expect(hash).toMatch(/^[a-f0-9]{64}$/);
    expect(hash).toBe('8dfd485465bd380a965dbf363bff416f3a4d9c108e69d1e38ee8de95ae8c6cf9');
  });

  it('WP-116.1 & TC-506: should create compliant AuditRecord with zero raw plaintext', () => {
    const rawImage = Buffer.from('Mock Image Binary Data');
    const rawText = '11010519491231002X';
    const textSha256 = computeSha256(rawText);

    const record = createAuditRecord({
      jobId: 'job_test_001',
      sourceFileName: 'policy_scan.png',
      sourceImageBuffer: rawImage,
      sourceWidth: 1200,
      sourceHeight: 1600,
      entities: [
        {
          type: PiiEntityType.ID_CARD,
          textSha256,
          textLength: 18,
          box: { left: 100, top: 200, width: 300, height: 32 },
          confidence: 0.99,
          sourceStage: 'STAGE_1_REGEX',
        },
      ],
      masksAppliedCount: 1,
      timings: {
        ocrMs: 35.5,
        detectionMs: 12.3,
        interpolationMs: 4.1,
        renderingMs: 8.2,
        totalMs: 60.1,
      },
      pendingReview: [
        {
          box: { left: 50, top: 80, width: 200, height: 30 },
          type: PiiEntityType.ORG,
          reason: 'AMBIGUOUS_ENTITY: Counterparty role unconfirmed',
          confidence: 0.75,
        },
      ],
    });

    expect(record.jobId).toBe('job_test_001');
    expect(record.sourceImage.fileName).toBe('policy_scan.png');
    expect(record.sourceImage.sha256).toBe(computeSha256(rawImage));
    expect(record.stats.totalEntitiesFound).toBe(1);
    expect(record.stats.totalMasksApplied).toBe(1);
    expect(record.stats.entityCounts.ID_CARD).toBe(1);
    expect(record.entities[0]!.textSha256).toBe(textSha256);
    expect(record.pendingReview).toHaveLength(1);

    // Validate schema compliance
    const validation = validateAuditSchema(record);
    expect(validation.valid).toBe(true);
    expect(validation.errors).toHaveLength(0);
  });

  it('WP-116.1 & TC-506: should create compliant BatchAuditReport consolidating multi-document records', () => {
    const rawImage1 = Buffer.from('Image 1 Data');
    const rawImage2 = Buffer.from('Image 2 Data');

    const rec1 = createAuditRecord({
      jobId: 'rec_1',
      sourceFileName: 'doc1.png',
      sourceImageBuffer: rawImage1,
      sourceWidth: 800,
      sourceHeight: 600,
      entities: [
        {
          type: PiiEntityType.PHONE,
          textSha256: computeSha256('13800138000'),
          textLength: 11,
          box: { left: 40, top: 50, width: 120, height: 20 },
          confidence: 0.98,
          sourceStage: 'STAGE_1_REGEX',
        },
      ],
      masksAppliedCount: 1,
      timings: { ocrMs: 20, detectionMs: 10, interpolationMs: 2, renderingMs: 5, totalMs: 37 },
    });

    const rec2 = createAuditRecord({
      jobId: 'rec_2',
      sourceFileName: 'doc2.png',
      sourceImageBuffer: rawImage2,
      sourceWidth: 1000,
      sourceHeight: 1200,
      entities: [],
      masksAppliedCount: 0,
      timings: { ocrMs: 15, detectionMs: 5, interpolationMs: 1, renderingMs: 3, totalMs: 24 },
    });

    const batchReport = createBatchAuditReport({
      jobId: 'batch_001',
      records: [rec1, rec2],
      errors: [
        {
          sourceFileName: 'corrupted.jpg',
          errorCode: MaskraErrorCode.ERR_IMAGE_DECODE_FAILED,
          errorMessage: 'libvips failed to decode damaged header',
        },
      ],
    });

    expect(batchReport.totalProcessed).toBe(2);
    expect(batchReport.totalFailed).toBe(1);
    expect(batchReport.records).toHaveLength(2);
    expect(batchReport.errors).toHaveLength(1);
    expect(batchReport.errors![0]!.errorCode).toBe(MaskraErrorCode.ERR_IMAGE_DECODE_FAILED);

    const validation = validateAuditSchema(batchReport);
    expect(validation.valid).toBe(true);
    expect(validation.errors).toHaveLength(0);
  });

  it('WP-116.3: should correctly format audit report path and export .maskra_audit.json to disk', async () => {
    const imagePath = path.join(tempDir, 'sample_contract.jpg');
    const auditPath = formatAuditReportPath(imagePath);

    expect(auditPath).toBe(path.join(tempDir, 'sample_contract.maskra_audit.json'));

    const record = createAuditRecord({
      sourceFileName: 'sample_contract.jpg',
      sourceImageBuffer: Buffer.from('Mock Image Bytes'),
      sourceWidth: 1000,
      sourceHeight: 800,
      entities: [
        {
          type: PiiEntityType.ID_CARD,
          textSha256: computeSha256('11010519491231002X'),
          textLength: 18,
          box: { left: 10, top: 20, width: 150, height: 25 },
          confidence: 0.99,
          sourceStage: 'STAGE_1_REGEX',
        },
      ],
      masksAppliedCount: 1,
      timings: { ocrMs: 10, detectionMs: 5, interpolationMs: 2, renderingMs: 4, totalMs: 21 },
    });

    await exportAuditReport(record, auditPath);

    const savedFile = await fs.readFile(auditPath, 'utf-8');
    expect(savedFile).toContain('"jobId"');
    expect(savedFile).toContain('"sourceImage"');
    expect(savedFile).not.toContain('11010519491231002X');

    const parsed = JSON.parse(savedFile) as unknown;
    const validation = validateAuditSchema(parsed);
    expect(validation.valid).toBe(true);
  });

  it('WP-116.4: should reject invalid audit records violating schema or zero-plaintext constraint', () => {
    // 1. Missing required fields
    const invalidObj = { jobId: 'test' };
    const res1 = validateAuditSchema(invalidObj);
    expect(res1.valid).toBe(false);
    expect(res1.errors.length).toBeGreaterThan(0);

    // 2. Critical violation: entity containing raw plaintext 'text'
    const violationRecord = {
      jobId: 'job_violation',
      generatedAt: new Date().toISOString(),
      engineVersion: '0.1.0',
      sourceImage: {
        fileName: 'test.png',
        sha256: 'a'.repeat(64),
        width: 100,
        height: 100,
      },
      stats: { totalEntitiesFound: 1, totalMasksApplied: 1, entityCounts: {} },
      entities: [
        {
          type: 'ID_CARD',
          textSha256: 'b'.repeat(64),
          textLength: 18,
          box: { left: 0, top: 0, width: 10, height: 10 },
          confidence: 0.99,
          sourceStage: 'STAGE_1_REGEX',
          text: '11010519491231002X', // CRITICAL LEAK
        },
      ],
      timings: { ocrMs: 1, detectionMs: 1, interpolationMs: 1, renderingMs: 1, totalMs: 4 },
    };

    const res2 = validateAuditSchema(violationRecord);
    expect(res2.valid).toBe(false);
    expect(res2.errors.some((e) => e.includes('CRITICAL VIOLATION'))).toBe(true);
  });
});
