/**
 * OCR Image Preprocessing Pipeline for DBNet (WP-103.1)
 * Scaling, RGB normalization, 32-multiple padding, and NCHW tensor construction
 * @module maskra/core/ocr/preprocessor
 */

import * as ort from 'onnxruntime-node';
import sharp, { type Metadata } from 'sharp';
import { MaskraError, MaskraErrorCode } from '../types/error.js';

export interface PreprocessOptions {
  /** Maximum dimension limit for DBNet scaling (default: 960) */
  maxSideLen?: number;
}

export interface PreprocessedImage {
  /** NCHW float32 tensor of shape [1, 3, targetHeight, targetWidth] */
  tensor: ort.Tensor;
  /** Original image width in pixels */
  srcWidth: number;
  /** Original image height in pixels */
  srcHeight: number;
  /** Preprocessed target width (multiple of 32) */
  targetWidth: number;
  /** Preprocessed target height (multiple of 32) */
  targetHeight: number;
  /** Vertical scale ratio: srcHeight / targetHeight */
  ratioH: number;
  /** Horizontal scale ratio: srcWidth / targetWidth */
  ratioW: number;
}

/** ImageNet standard RGB normalization coefficients */
const RGB_MEAN = [0.485, 0.456, 0.406];
const RGB_STD = [0.229, 0.224, 0.225];

/**
 * Computes destination dimensions adhering to DBNet's multiple-of-32 constraint
 * while preserving aspect ratio.
 */
export function calculateDbNetDimensions(
  srcWidth: number,
  srcHeight: number,
  maxSideLen = 960
): { targetWidth: number; targetHeight: number; ratioH: number; ratioW: number } {
  let targetW = srcWidth;
  let targetH = srcHeight;
  const maxDim = Math.max(srcWidth, srcHeight);

  if (maxDim > maxSideLen) {
    const scale = maxSideLen / maxDim;
    targetW = Math.round(srcWidth * scale);
    targetH = Math.round(srcHeight * scale);
  }

  // Force both dimensions to be divisible by 32 (DBNet network requirement)
  targetW = Math.max(32, Math.round(targetW / 32) * 32);
  targetH = Math.max(32, Math.round(targetH / 32) * 32);

  const ratioH = srcHeight / targetH;
  const ratioW = srcWidth / targetW;

  return { targetWidth: targetW, targetHeight: targetH, ratioH, ratioW };
}

/**
 * Preprocesses an image buffer into an ONNX-compatible NCHW float32 tensor.
 */
export async function preprocessImageForDbNet(
  imageBuffer: Buffer,
  options: PreprocessOptions = {}
): Promise<PreprocessedImage> {
  let metadata: Metadata;
  try {
    metadata = await sharp(imageBuffer).metadata();
  } catch {
    throw new MaskraError(
      'Failed to decode input image metadata',
      MaskraErrorCode.ERR_IMAGE_DECODE_FAILED,
      'DECODE'
    );
  }

  const srcWidth = metadata.width;
  const srcHeight = metadata.height;

  if (!srcWidth || !srcHeight || srcWidth <= 0 || srcHeight <= 0) {
    throw new MaskraError(
      'Invalid image dimensions detected during decode',
      MaskraErrorCode.ERR_IMAGE_DECODE_FAILED,
      'DECODE',
      { width: srcWidth, height: srcHeight }
    );
  }

  const { targetWidth, targetHeight, ratioH, ratioW } = calculateDbNetDimensions(
    srcWidth,
    srcHeight,
    options.maxSideLen ?? 960
  );

  let rawRgbBuffer: Buffer;
  try {
    rawRgbBuffer = await sharp(imageBuffer)
      .resize(targetWidth, targetHeight, { fit: 'fill' })
      .removeAlpha()
      .toColourspace('srgb')
      .raw()
      .toBuffer();
  } catch {
    throw new MaskraError(
      'Failed to transform and rasterize image to raw RGB pixel buffer',
      MaskraErrorCode.ERR_IMAGE_DECODE_FAILED,
      'DECODE'
    );
  }

  const totalPixels = targetWidth * targetHeight;
  const nchwData = new Float32Array(3 * totalPixels);
  const rOffset = 0;
  const gOffset = totalPixels;
  const bOffset = 2 * totalPixels;

  const meanR = RGB_MEAN[0]!;
  const meanG = RGB_MEAN[1]!;
  const meanB = RGB_MEAN[2]!;
  const stdR = RGB_STD[0]!;
  const stdG = RGB_STD[1]!;
  const stdB = RGB_STD[2]!;

  for (let i = 0; i < totalPixels; i++) {
    const rawIdx = i * 3;
    const r = rawRgbBuffer[rawIdx]! / 255.0;
    const g = rawRgbBuffer[rawIdx + 1]! / 255.0;
    const b = rawRgbBuffer[rawIdx + 2]! / 255.0;

    nchwData[rOffset + i] = (r - meanR) / stdR;
    nchwData[gOffset + i] = (g - meanG) / stdG;
    nchwData[bOffset + i] = (b - meanB) / stdB;
  }

  const tensor = new ort.Tensor('float32', nchwData, [1, 3, targetHeight, targetWidth]);

  return {
    tensor,
    srcWidth,
    srcHeight,
    targetWidth,
    targetHeight,
    ratioH,
    ratioW,
  };
}
