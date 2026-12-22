/**
 * CRNN/SVTR Text Recognition Forward Inference Operator (WP-104.2)
 * Dispatches normalized text tensors to PP-OCRv4 Recognition ONNX session
 * @module maskra/core/ocr/rec_infer
 */

import type * as ort from 'onnxruntime-node';
import type { OrtSessionManager } from './ort_session.js';

export interface RecInferenceOutput {
  /** Raw logits/probabilities Float32Array */
  data: Float32Array;
  /** Tensor shape: [batchSize, timeSteps, classCount] */
  shape: readonly number[];
  batchSize: number;
  timeSteps: number;
  classCount: number;
  durationMs: number;
}

/**
 * Text Recognition forward inference operator.
 */
export class TextRecognizerOperator {
  constructor(
    private sessionManager: OrtSessionManager,
    private sessionName = 'ocr_rec'
  ) {}

  /**
   * Executes recognition model inference on a normalized NCHW [1, 3, 48, W] tensor.
   */
  public async infer(inputTensor: ort.Tensor): Promise<RecInferenceOutput> {
    const sessionInfo = this.sessionManager.getSession(this.sessionName);
    if (!sessionInfo) {
      throw new Error(
        `Recognition session '${this.sessionName}' not found in OrtSessionManager. Please load model first.`
      );
    }

    const session = sessionInfo.session;
    const inputName = session.inputNames[0] || 'x';

    const startTime = performance.now();
    const feeds: Record<string, ort.Tensor> = {
      [inputName]: inputTensor,
    };

    const outputs = await session.run(feeds);
    const durationMs = Math.round(performance.now() - startTime);

    const outputName = session.outputNames[0] || Object.keys(outputs)[0];
    if (!outputName || !outputs[outputName]) {
      throw new Error(`Inference returned empty output for session '${this.sessionName}'`);
    }

    const outputTensor = outputs[outputName]!;
    const shape = outputTensor.dims; // e.g. [1, T, C] or [T, 1, C]
    const data = outputTensor.data as Float32Array;

    let batchSize = 1;
    let timeSteps = 1;
    let classCount = 6625;

    if (shape.length === 3) {
      batchSize = shape[0]!;
      timeSteps = shape[1]!;
      classCount = shape[2]!;
    } else if (shape.length === 2) {
      timeSteps = shape[0]!;
      classCount = shape[1]!;
    }

    return {
      data,
      shape,
      batchSize,
      timeSteps,
      classCount,
      durationMs,
    };
  }
}
