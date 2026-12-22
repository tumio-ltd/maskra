/**
 * PP-OCRv4 DBNet Text Line Detector Engine (WP-103.4)
 * Orchestrates image preprocessing, ORT inference, contour postprocessing, and topology optimization
 * @module maskra/core/ocr/text_detector
 */

import type * as ort from 'onnxruntime-node';
import {
  postProcessDbNet,
  type DbNetPostProcessOptions,
  type DetectedBox,
} from './dbnet_postprocessor.js';
import type { OrtSessionManager } from './ort_session.js';
import { detectColumnGaps, orderClockwiseQuad, splitGluedQuad } from './polygon_topology.js';
import { preprocessImageForDbNet, type PreprocessOptions } from './preprocessor.js';

export interface TextDetectorOptions {
  preprocess?: PreprocessOptions;
  postprocess?: DbNetPostProcessOptions;
  enableAntiStickingSplit?: boolean;
}

/**
 * High-performance text detector leveraging DBNet ONNX inference.
 */
export class TextDetector {
  constructor(
    private sessionManager: OrtSessionManager,
    private sessionName = 'ocr_det',
    private options: TextDetectorOptions = {}
  ) {}

  /**
   * Executes end-to-end text line detection on an input image buffer.
   */
  public async detect(imageBuffer: Buffer): Promise<DetectedBox[]> {
    // 1. Preprocess image into NCHW float32 tensor
    const preprocessed = await preprocessImageForDbNet(imageBuffer, this.options.preprocess);

    // 2. Obtain ORT session
    const sessionInfo = this.sessionManager.getSession(this.sessionName);
    if (!sessionInfo) {
      throw new Error(
        `Text detector session '${this.sessionName}' not found. Please load model into OrtSessionManager first.`
      );
    }

    const session = sessionInfo.session;
    const inputName = session.inputNames[0] || 'x';

    // 3. Execute model inference
    const feeds: Record<string, ort.Tensor> = {
      [inputName]: preprocessed.tensor,
    };
    const outputs = await session.run(feeds);

    const outputName = session.outputNames[0] || Object.keys(outputs)[0];
    if (!outputName || !outputs[outputName]) {
      throw new Error(`Inference returned empty output for session '${this.sessionName}'`);
    }

    const outputTensor = outputs[outputName]!;
    const probData = outputTensor.data as Float32Array;

    // 4. Post-process probability map into detected bounding polygons
    const detectedBoxes = postProcessDbNet(
      probData,
      preprocessed.targetWidth,
      preprocessed.targetHeight,
      preprocessed.srcWidth,
      preprocessed.srcHeight,
      preprocessed.ratioW,
      preprocessed.ratioH,
      this.options.postprocess
    );

    // 5. Post-topology optimization: clockwise ordering and anti-sticking column split (RSK-04)
    const refinedBoxes: DetectedBox[] = [];

    for (const box of detectedBoxes) {
      let quads = [orderClockwiseQuad(box.polygon)];

      if (this.options.enableAntiStickingSplit !== false) {
        const targetX1 = Math.max(0, Math.floor(box.bbox.left / preprocessed.ratioW));
        const targetX2 = Math.min(
          preprocessed.targetWidth,
          Math.ceil((box.bbox.left + box.bbox.width) / preprocessed.ratioW)
        );
        const targetY1 = Math.max(0, Math.floor(box.bbox.top / preprocessed.ratioH));
        const targetY2 = Math.min(
          preprocessed.targetHeight,
          Math.ceil((box.bbox.top + box.bbox.height) / preprocessed.ratioH)
        );

        const profileLen = targetX2 - targetX1;
        if (profileLen > 20) {
          const profile = new Array(profileLen).fill(0);
          for (let x = 0; x < profileLen; x++) {
            const curX = targetX1 + x;
            let colSum = 0;
            for (let curY = targetY1; curY < targetY2; curY++) {
              colSum += probData[curY * preprocessed.targetWidth + curX] ?? 0;
            }
            profile[x] = colSum;
          }

          const gaps = detectColumnGaps(profile, { minGapWidth: 6, valleyThresh: 0.1 });
          if (gaps.length > 0) {
            const scaledGaps = gaps.map((g) => Math.round((targetX1 + g) * preprocessed.ratioW));
            quads = splitGluedQuad(quads[0]!, scaledGaps);
          }
        }
      }

      for (const quad of quads) {
        const minX = Math.min(...quad.map((p) => p.x));
        const maxX = Math.max(...quad.map((p) => p.x));
        const minY = Math.min(...quad.map((p) => p.y));
        const maxY = Math.max(...quad.map((p) => p.y));

        refinedBoxes.push({
          polygon: quad,
          bbox: {
            left: minX,
            top: minY,
            width: Math.max(1, maxX - minX),
            height: Math.max(1, maxY - minY),
          },
          score: box.score,
        });
      }
    }

    return refinedBoxes;
  }
}
