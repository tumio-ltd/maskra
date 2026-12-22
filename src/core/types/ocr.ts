/**
 * OCR Results and Token Sequence Structures
 * @module maskra/core/types/ocr
 */

import type { BoundingBox, Polygon4 } from './geometry.js';

/** Single text-line granularity OCR recognition artifact */
export interface OcrTextLine {
  /** Physical polygon of the text line */
  polygon: Polygon4;
  /** Outer bounding box for coarse filtering and fast layout calculation */
  bbox: BoundingBox;
  /** Recognized full text content */
  text: string;
  /** OCR recognition confidence score (0.0 ~ 1.0) */
  confidence: number;
  /** Line rotation angle in radians, used for tilt compensation */
  rotationAngle?: number;
}

/** Complete output of the OCR phase */
export interface OcrResult {
  /** Array of recognized text lines */
  lines: OcrTextLine[];
  /** Width of the input image in pixels */
  imageWidth: number;
  /** Height of the input image in pixels */
  imageHeight: number;
  /** Execution duration in milliseconds */
  durationMs: number;
}

/** OCR Engine abstract interface contract */
export interface IOcrEngine {
  /**
   * Asynchronously initialize the OCR engine:
   * loads ONNX models and runs session warmup in memory.
   */
  init(config?: { modelPath?: string; threads?: number }): Promise<void>;

  /**
   * Execute OCR recognition on an input image buffer,
   * returning line-level text, bounding boxes, and 4-point polygons.
   */
  recognize(imageBuffer: Buffer): Promise<OcrResult>;

  /**
   * Dispose underlying ONNX runtime sessions and native C++ heap memory.
   */
  dispose(): Promise<void>;
}
