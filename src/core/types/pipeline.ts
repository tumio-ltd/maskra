/**
 * Pipeline Facade Options and Lifecycle Contracts
 * @module maskra/core/types/pipeline
 */

import type { AuditRecord } from './audit.js';
import type { MaskraError } from './error.js';
import type { MaskStrategy, PiiEntityType, SupportedLanguage } from './pii.js';

/** Redaction options configuring the pipeline */
export interface PipelineOptions {
  /** Language detection and layout mode (default: 'auto') */
  lang?: SupportedLanguage;
  /** Visual masking algorithm strategy (default: 'black_box') */
  strategy?: MaskStrategy;
  /** Explicit subset of PII entities to detect (default: all) */
  entities?: PiiEntityType[];
  /** Whether to generate SHA256 audit record (default: true) */
  generateAuditReport?: boolean;
  /** Domain whitelist keywords/terms to exempt from redaction (RSK-02, RSK-13) */
  whitelist?: string[];
  /** Redundant safety padding ratio (default: 0.04 = 4%) */
  paddingRatio?: number;
  /** Document profile identifier or custom profile config */
  profile?: string | Record<string, unknown>;
  /** Corporate entity disambiguation exemption level (RSK-13) */
  corporateExemptionLevel?: 'strict' | 'balanced' | 'permissive';
  /** Whether to redact vehicle identification (plate number, VIN, engine number) (default: true under insurance_policy) */
  maskVehicleId?: boolean;
  /** Fail with ERR_INCOMPLETE_REDACTION if any detected entity has invalid coordinates (DEC-11, RSK-15) */
  strict?: boolean;
}

/** Output product of a single image redaction */
export interface PipelineOutput {
  /** Physical overwritten output image buffer */
  redactedImageBuffer: Buffer;
  /** Cryptographic compliance audit record */
  auditRecord?: AuditRecord;
  /** Total count of redaction masks physically applied */
  masksAppliedCount: number;
  /** Total count of sensitive entities logically detected */
  masksDetectedCount?: number;
  /** Number of masks skipped due to invalid bounding boxes */
  invalidMasksCount?: number;
  /** Coordinate anomaly or skipped mask warnings */
  warnings?: string[];
}

/** Batch processing single item input */
export interface BatchItemInput {
  id: string;
  buffer?: Buffer;
  filePath?: string;
}

/** Batch processing single item output (discriminated union) */
export type BatchItemOutput =
  { id: string; ok: true; output: PipelineOutput } | { id: string; ok: false; error: MaskraError };

/** Top-level unified pipeline facade interface */
export interface IMaskraPipeline {
  /** Asynchronously initialize ONNX model weights and warmup sessions */
  init(): Promise<void>;

  /** Execute redaction on a single image buffer */
  redact(imageBuffer: Buffer, options?: PipelineOptions): Promise<PipelineOutput>;

  /**
   * Batch processing interface supporting AsyncIterable streams,
   * lazy buffer loading, and memory backpressure (RSS <= 512MB).
   */
  redactBatch(
    items: AsyncIterable<BatchItemInput> | Array<BatchItemInput>,
    options?: PipelineOptions & { concurrency?: number }
  ): AsyncIterable<BatchItemOutput>;

  /** Explicitly release ONNX runtime sessions and native C++ heap memory */
  dispose(): Promise<void>;
}
