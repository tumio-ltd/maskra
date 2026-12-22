/**
 * PII Entities, Redaction Masks, and Stage Protocol
 * @module maskra/core/types/pii
 */

import type { BoundingBox } from './geometry.js';
import type { OcrTextLine } from './ocr.js';

/** Supported PII entity classification enum */
export enum PiiEntityType {
  PERSON = 'PERSON', // Chinese name
  PERSON_EN = 'PERSON_EN', // English name
  ID_CARD = 'ID_CARD', // Resident Identity Card (Mainland China 18-digit)
  PHONE = 'PHONE', // Mobile or fixed telephone number
  USCC = 'USCC', // Unified Social Credit Identifier (18-digit GB 32100)
  SSN = 'SSN', // US Social Security Number
  PASSPORT = 'PASSPORT', // Passport number
  CREDIT_CARD = 'CREDIT_CARD', // Bank card / Credit card number (Luhn verified)
  IBAN = 'IBAN', // International Bank Account Number (ISO 13616)
  EMAIL = 'EMAIL', // Email address
  ADDRESS = 'ADDRESS', // Chinese address
  ADDRESS_EN = 'ADDRESS_EN', // English address
  ORG = 'ORG', // Organization / Corporate entity name
  TAX_ID = 'TAX_ID', // Tax identification number / US EIN
  LEGAL_REP = 'LEGAL_REP', // Legal representative name in enterprise documents
  CORP_BANK_ACCOUNT = 'CORP_BANK_ACCOUNT', // Corporate bank settlement account number
  TRADE_SECRET_ID = 'TRADE_SECRET_ID', // Trade secret code / Contract confidentiality level
  CUSTOM = 'CUSTOM', // Custom regular expression rule (e.g. vehicle license plate, VIN, engine number)
}

/** Visual masking algorithm strategy union type */
export type MaskStrategy = 'black_box' | 'pixelate' | 'blur';

/** Supported language detection and layout profile mode */
export type SupportedLanguage = 'auto' | 'zh' | 'en' | 'multilingual';

/** Micro-stage identifier within the cascade detector pipeline */
export type CascadeDetectorStage =
  | 'STAGE_1_REGEX' // High-precision regex & checksum (ID/Luhn/SSN/IBAN)
  | 'STAGE_1_ANCHOR' // Pre/post anchor guidance in document layout
  | 'STAGE_2_TRIE' // Double-array Trie state machine (Admin divisions / Surnames)
  | 'STAGE_3_NER' // Transformers.js INT8 deep learning model
  | 'STAGE_4_WHITELIST'; // Domain whitelist filtering and disambiguation

/** Macro pipeline execution stages for unified error tracing and lifecycle tracking */
export type PipelineStage =
  | 'INIT' // Engine initialization and session warmup
  | 'DECODE' // Image decoding and format validation
  | 'OCR' // Text detection and recognition
  | 'DETECTION' // Multi-stage cascade PII detection
  | 'INTERPOLATION' // Physical sub-pixel coordinate interpolation
  | 'RENDERING' // sharp physical pixel overwrite and metadata scrubbing
  | 'BACKPRESSURE' // Memory water level monitoring and flow control
  | 'IPC'; // Desktop Sidecar NDJSON stream flow

/** Details of a detected sensitive entity */
export interface DetectedEntity {
  type: PiiEntityType;
  /**
   * Sensitive raw plaintext snippet.
   * @internal
   * Used only ephemerally during coordinate interpolation for character weight calculation.
   * Immediately dereferenced after interpolation; NEVER written to production logs,
   * persistence, or external audit reports.
   */
  text: string;
  /** Starting character index within the text line (inclusive) */
  startIdx: number;
  /** Ending character index within the text line (exclusive) */
  endIdx: number;
  /** Detection confidence score (0.0 ~ 1.0) */
  confidence: number;
  /** Sub-stage of the cascade detector that identified this entity */
  sourceStage: CascadeDetectorStage;
}

/** Physical pixel redaction target determined after interpolation */
export interface RedactionMask {
  targetBox: BoundingBox;
  entityType: PiiEntityType;
  /** Masking visual style: black_box, pixelate, or blur */
  strategy: MaskStrategy;
  /** Redundant safety padding in pixels */
  padding: number;
}

/** PII Detector interface contract */
export interface IPiiDetector {
  /** Register domain exclusion whitelist (array, local JSON path, or JSON string) */
  loadWhitelist(whitelist: string[] | string): Promise<void>;

  /** Detect sensitive entities on a single OCR line, optionally with multi-line layout context */
  detect(line: OcrTextLine, context?: OcrTextLine[]): Promise<DetectedEntity[]>;

  /** Batch detection interface leveraging vectorized acceleration */
  detectBatch(lines: OcrTextLine[]): Promise<Map<OcrTextLine, DetectedEntity[]>>;
}

/** Sub-line coordinate interpolator interface contract */
export interface ICoordinateInterpolator {
  /** Compute accurate pixel-level bounding mask for a sensitive entity */
  interpolate(
    line: OcrTextLine,
    entity: DetectedEntity,
    options?: { paddingRatio?: number; lang?: SupportedLanguage }
  ): RedactionMask;
}

/** Physical rendering accounting and execution result (DEC-11, RSK-15) */
export interface RenderResult {
  /** Clean, scrubbed, irreversibly redacted image buffer */
  redactedBuffer: Buffer;
  /** Actual count of masks physically rendered on the image */
  renderedCount: number;
  /** Number of masks skipped due to invalid bounding boxes (NaN, zero dimension, out of bounds) */
  invalidCount: number;
  /** Warning detail list */
  warnings?: string[];
}

/** Mask renderer interface contract */
export interface IMaskRenderer {
  /** Physically overwrite sensitive pixel regions on the base image buffer */
  render(
    imageBuffer: Buffer,
    masks: RedactionMask[],
    outputFormat?: 'png' | 'jpeg' | 'webp'
  ): Promise<Buffer>;

  /**
   * Render with physical accounting and coordinate validation (DEC-11, RSK-15)
   */
  renderResult?(
    imageBuffer: Buffer,
    masks: RedactionMask[],
    outputFormat?: 'png' | 'jpeg' | 'webp'
  ): Promise<RenderResult>;
}
