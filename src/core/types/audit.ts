/**
 * Audit Record and Compliance Data Contracts
 * @module maskra/core/types/audit
 */

import type { MaskraErrorCode } from './error.js';
import type { BoundingBox } from './geometry.js';
import type { CascadeDetectorStage, PiiEntityType } from './pii.js';

/** Single document redaction audit record */
export interface AuditRecord {
  /** Task / Job unique identifier */
  jobId: string;
  /** ISO 8601 timestamp when audit record was generated */
  generatedAt: string;
  /** SemVer version of the Maskra engine */
  engineVersion: string;
  /** Source image metadata and SHA256 unique cryptographic fingerprint */
  sourceImage: {
    fileName: string;
    sha256: string;
    width: number;
    height: number;
  };
  /** Aggregate statistics of detected entities and applied masks */
  stats: {
    totalEntitiesFound: number;
    totalMasksApplied: number;
    /** Number of masks skipped due to invalid bounding boxes (DEC-11, RSK-15) */
    invalidMasksCount?: number;
    entityCounts: Partial<Record<PiiEntityType, number>>;
  };
  /** Geometric coordinate anomaly warnings (DEC-11, RSK-15) */
  warnings?: string[];
  /**
   * Redaction details.
   * Zero-disk compliance: NEVER contains raw plaintext;
   * only SHA256 hashes, lengths, coordinates, and stages are recorded.
   */
  entities: Array<{
    type: PiiEntityType;
    textSha256: string;
    textLength: number;
    box: BoundingBox;
    confidence: number;
    sourceStage: CascadeDetectorStage;
  }>;
  /** Ambiguous entity candidates marked for human review (RSK-13) */
  pendingReview?: Array<{
    box: BoundingBox;
    type: PiiEntityType;
    reason: string;
    confidence: number;
  }>;
  /** Execution timings per pipeline stage in milliseconds */
  timings: {
    ocrMs: number;
    detectionMs: number;
    interpolationMs: number;
    renderingMs: number;
    totalMs: number;
  };
}

/** Aggregate batch audit report contract for directory scans or multi-image jobs */
export interface BatchAuditReport {
  /** Batch task unique identifier */
  jobId: string;
  /** ISO 8601 timestamp of report generation */
  generatedAt: string;
  /** Engine SemVer version */
  engineVersion: string;
  /** Total count of successfully processed images */
  totalProcessed: number;
  /** Total count of failed images */
  totalFailed: number;
  /** List of individual document audit records */
  records: Array<{
    sourceImage: AuditRecord['sourceImage'];
    stats: AuditRecord['stats'];
    entities: AuditRecord['entities'];
    timings: AuditRecord['timings'];
    pendingReview?: AuditRecord['pendingReview'];
  }>;
  /** Failure details for damaged or unprocessable documents */
  errors?: Array<{
    sourceFileName: string;
    errorCode: MaskraErrorCode | string;
    errorMessage: string;
  }>;
  /** Global pending review items across all documents in the batch */
  pendingReview?: Array<{
    sourceFileName: string;
    box: BoundingBox;
    type: PiiEntityType;
    reason: string;
    confidence: number;
  }>;
}
