/**
 * Affine Perspective Alignment & Height Normalization (48px) for PP-OCRv4 (WP-104.1)
 * Extracts tilted quad text slices, deskews, and normalizes to fixed height 48px
 * @module maskra/core/ocr/text_warper
 */

import * as ort from 'onnxruntime-node';
import sharp, { type Metadata } from 'sharp';
import type { Polygon4 } from '../types/geometry.js';
import { orderClockwiseQuad } from './polygon_topology.js';

export interface WarpedTextLine {
  /** NCHW float32 tensor of shape [1, 3, 48, targetWidth] */
  tensor: ort.Tensor;
  /** Flattened cropped image buffer (PNG) */
  cropBuffer: Buffer;
  /** Physical width before resize */
  cropWidth: number;
  /** Physical height before resize */
  cropHeight: number;
  /** Target width (>= 32) */
  targetWidth: number;
  /** Target height (fixed 48px) */
  targetHeight: number;
  /** Detected text inclination angle in radians */
  rotationAngle: number;
}

/**
 * Calculates physical dimensions and rotation angle of an ordered quad.
 */
export function calculateQuadGeometry(quad: Polygon4): {
  width: number;
  height: number;
  angleRad: number;
  angleDeg: number;
  centroid: { x: number; y: number };
} {
  const [tl, tr, br, bl] = orderClockwiseQuad(quad);

  const topWidth = Math.hypot(tr.x - tl.x, tr.y - tl.y);
  const bottomWidth = Math.hypot(br.x - bl.x, br.y - bl.y);
  const leftHeight = Math.hypot(bl.x - tl.x, bl.y - tl.y);
  const rightHeight = Math.hypot(br.x - tr.x, br.y - tr.y);

  const width = Math.max(1, Math.round((topWidth + bottomWidth) / 2));
  const height = Math.max(1, Math.round((leftHeight + rightHeight) / 2));

  // Heading angle along top edge
  const angleRad = Math.atan2(tr.y - tl.y, tr.x - tl.x);
  const angleDeg = (angleRad * 180) / Math.PI;

  const centroid = {
    x: (tl.x + tr.x + br.x + bl.x) / 4,
    y: (tl.y + tr.y + br.y + bl.y) / 4,
  };

  return { width, height, angleRad, angleDeg, centroid };
}

/**
 * Extracts, deskews, and normalizes a text line slice to fixed height 48px.
 */
export async function warpAndNormalizeTextLine(
  imageBuffer: Buffer,
  quad: Polygon4,
  options: { targetHeight?: number; minWidth?: number } = {}
): Promise<WarpedTextLine> {
  const targetH = options.targetHeight ?? 48;
  const minW = options.minWidth ?? 32;

  const [tl, tr, br, bl] = orderClockwiseQuad(quad);
  const { width: rawW, height: rawH, angleRad, angleDeg } = calculateQuadGeometry([tl, tr, br, bl]);

  let metadata: Partial<Metadata>;
  try {
    metadata = await sharp(imageBuffer).metadata();
  } catch {
    metadata = {};
  }
  const imgW = metadata.width || 2000;
  const imgH = metadata.height || 2000;

  // Compute outer bounding box clamped within image bounds
  const minX = Math.max(0, Math.min(imgW - 1, Math.floor(Math.min(tl.x, tr.x, br.x, bl.x))));
  const maxX = Math.max(minX + 1, Math.min(imgW, Math.ceil(Math.max(tl.x, tr.x, br.x, bl.x))));
  const minY = Math.max(0, Math.min(imgH - 1, Math.floor(Math.min(tl.y, tr.y, br.y, bl.y))));
  const maxY = Math.max(minY + 1, Math.min(imgH, Math.ceil(Math.max(tl.y, tr.y, br.y, bl.y))));

  const cropW = Math.max(1, maxX - minX);
  const cropH = Math.max(1, maxY - minY);

  // Extract region
  let slicePipeline = sharp(imageBuffer).extract({
    left: minX,
    top: minY,
    width: cropW,
    height: cropH,
  });

  // Deskew if significant tilt (> 0.5 degrees)
  if (Math.abs(angleDeg) > 0.5) {
    slicePipeline = slicePipeline.rotate(-angleDeg, {
      background: { r: 255, g: 255, b: 255, alpha: 1 },
    });
  }

  // Calculate normalized width proportional to 48px height
  const scale = targetH / Math.max(1, rawH);
  const targetW = Math.max(minW, Math.round(rawW * scale));

  // Resize to [targetW, targetH]
  const resizedBuffer = await slicePipeline
    .resize(targetW, targetH, { fit: 'fill' })
    .removeAlpha()
    .toColourspace('srgb')
    .raw()
    .toBuffer();

  const cropBuffer = await slicePipeline.png().toBuffer();

  // Organization into NCHW Float32Array: (pixel / 255.0 - 0.5) / 0.5 = pixel / 127.5 - 1.0
  const totalPixels = targetW * targetH;
  const nchwData = new Float32Array(3 * totalPixels);
  const rOffset = 0;
  const gOffset = totalPixels;
  const bOffset = 2 * totalPixels;

  for (let i = 0; i < totalPixels; i++) {
    const rawIdx = i * 3;
    const r = (resizedBuffer[rawIdx] ?? 0) / 127.5 - 1.0;
    const g = (resizedBuffer[rawIdx + 1] ?? 0) / 127.5 - 1.0;
    const b = (resizedBuffer[rawIdx + 2] ?? 0) / 127.5 - 1.0;

    nchwData[rOffset + i] = r;
    nchwData[gOffset + i] = g;
    nchwData[bOffset + i] = b;
  }

  const tensor = new ort.Tensor('float32', nchwData, [1, 3, targetH, targetW]);

  return {
    tensor,
    cropBuffer,
    cropWidth: rawW,
    cropHeight: rawH,
    targetWidth: targetW,
    targetHeight: targetH,
    rotationAngle: angleRad,
  };
}
