/**
 * Error Codes and Runtime Exception Schema
 * @module maskra/core/types/error
 */

import type { PipelineStage } from './pii.js';

/** Maskra global standard error codes */
export enum MaskraErrorCode {
  /** Image corrupted, unsupported format, or libvips decoding failed */
  ERR_IMAGE_DECODE_FAILED = 'ERR_IMAGE_DECODE_FAILED',
  /** Input image has zero detectable text (blank page or landscape) */
  ERR_ZERO_TEXT_DETECTED = 'ERR_ZERO_TEXT_DETECTED',
  /** ONNX engine session initialization failed or model weights missing/corrupted */
  ERR_MODEL_INIT_FAILED = 'ERR_MODEL_INIT_FAILED',
  /** Resident memory exceeded 512MB threshold triggering backpressure pause */
  ERR_MEMORY_BACKPRESSURE_WARN = 'ERR_MEMORY_BACKPRESSURE_WARN',
  /** Desktop Tauri Sidecar IPC communication timed out or pipe broken */
  ERR_IPC_TIMEOUT = 'ERR_IPC_TIMEOUT',
  /** Coordinate out of bounds or geometric anomaly clamping warning */
  ERR_COORDINATE_OUT_OF_BOUNDS = 'ERR_COORDINATE_OUT_OF_BOUNDS',
  /** Sensitive entity detected but bounding box was invalid causing physical rendering failure */
  ERR_INCOMPLETE_REDACTION = 'ERR_INCOMPLETE_REDACTION',
  /** Security log or compliance data violation intercept */
  ERR_SECURITY_VIOLATION = 'ERR_SECURITY_VIOLATION',
}

/**
 * Maskra unified strongly-typed runtime exception class.
 * Strictly adheres to MASKRA_SECURE_LOG specifications:
 * error messages must NEVER interpolate raw plaintext sensitive words.
 */
export class MaskraError extends Error {
  readonly code: MaskraErrorCode;
  readonly stage: PipelineStage;
  readonly details?: Record<string, unknown>;

  constructor(
    message: string,
    code: MaskraErrorCode,
    stage: PipelineStage,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = 'MaskraError';
    this.code = code;
    this.stage = stage;
    this.details = details;
    Object.setPrototypeOf(this, MaskraError.prototype);
  }
}
