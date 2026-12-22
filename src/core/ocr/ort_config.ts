/**
 * ONNX Runtime Configuration and SIMD Optimization Settings
 * @module maskra/core/ocr/ort_config
 */

import * as ort from 'onnxruntime-node';

export interface OrtConfigOptions {
  /** Number of intra-operator threads for multi-core tensor parallel execution (default: 4) */
  intraOpNumThreads?: number;
  /** Number of inter-operator threads (default: 1) */
  interOpNumThreads?: number;
  /** Graph optimization level (default: 'all') */
  graphOptimizationLevel?: 'disabled' | 'basic' | 'extended' | 'all';
  /** Execution mode (default: 'sequential') */
  executionMode?: 'sequential' | 'parallel';
}

/**
 * Creates standardized InferenceSession.SessionOptions tuned for low latency
 * and multi-core CPU SIMD hardware acceleration (AVX2 / ARM NEON).
 */
export function createSessionOptions(
  options: OrtConfigOptions = {}
): ort.InferenceSession.SessionOptions {
  const sessionOptions: ort.InferenceSession.SessionOptions = {
    intraOpNumThreads: options.intraOpNumThreads ?? 4,
    interOpNumThreads: options.interOpNumThreads ?? 1,
    executionMode: options.executionMode ?? 'sequential',
    graphOptimizationLevel: options.graphOptimizationLevel ?? 'all',
  };

  return sessionOptions;
}

/**
 * Detect available CPU architecture and SIMD capability summary.
 */
export function getHardwareVectorizationInfo(): {
  arch: string;
  simdExpected: boolean;
  platform: string;
} {
  const arch = process.arch;
  const platform = process.platform;
  // x64 has AVX2/SSE4.2; arm64 has ARM NEON
  const simdExpected = arch === 'x64' || arch === 'arm64';

  return {
    arch,
    platform,
    simdExpected,
  };
}
