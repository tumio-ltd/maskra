/**
 * DBNet Post-Processing & Contour Polygon Extraction (WP-103.2)
 * Binarization, connected components labeling, score thresholding, and unclip expansion
 * @module maskra/core/ocr/dbnet_postprocessor
 */

import type { BoundingBox, Point2D, Polygon4 } from '../types/geometry.js';

export interface DbNetPostProcessOptions {
  /** Binarization probability threshold (default: 0.3) */
  thresh?: number;
  /** Minimum average score across polygon pixels to retain text box (default: 0.6) */
  boxThresh?: number;
  /** DBNet polygon unclip expansion ratio (default: 1.6) */
  unclipRatio?: number;
  /** Minimum pixel side size (default: 3) */
  minSize?: number;
  /** Maximum candidate boxes (default: 1000) */
  maxCandidates?: number;
}

export interface DetectedBox {
  polygon: Polygon4;
  bbox: BoundingBox;
  score: number;
}

/**
 * Extracts connected components from a binary probability map using BFS raster scanning.
 */
export function extractConnectedComponents(
  probData: Float32Array,
  width: number,
  height: number,
  thresh = 0.3
): Array<{ points: Point2D[]; meanScore: number }> {
  const totalPixels = width * height;
  const visited = new Uint8Array(totalPixels);
  const components: Array<{ points: Point2D[]; meanScore: number }> = [];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = y * width + x;
      if (visited[idx] || (probData[idx] ?? 0) < thresh) {
        continue;
      }

      // BFS to flood-fill connected component
      const queue: Point2D[] = [{ x, y }];
      visited[idx] = 1;

      const compPoints: Point2D[] = [];
      let scoreSum = 0;

      let head = 0;
      while (head < queue.length) {
        const pt = queue[head++]!;
        compPoints.push(pt);
        const pIdx = pt.y * width + pt.x;
        scoreSum += probData[pIdx] ?? 0;

        // 4-directional neighborhood
        const neighbors = [
          { x: pt.x + 1, y: pt.y },
          { x: pt.x - 1, y: pt.y },
          { x: pt.x, y: pt.y + 1 },
          { x: pt.x, y: pt.y - 1 },
        ];

        for (const n of neighbors) {
          if (n.x >= 0 && n.x < width && n.y >= 0 && n.y < height) {
            const nIdx = n.y * width + n.x;
            if (!visited[nIdx] && (probData[nIdx] ?? 0) >= thresh) {
              visited[nIdx] = 1;
              queue.push(n);
            }
          }
        }
      }

      if (compPoints.length >= 4) {
        components.push({
          points: compPoints,
          meanScore: scoreSum / compPoints.length,
        });
      }
    }
  }

  return components;
}

/**
 * Computes minimum oriented bounding box (quad) from component points using principal component angle.
 */
export function fitOrientedBoundingBox(points: Point2D[]): {
  box: Polygon4;
  width: number;
  height: number;
} {
  if (points.length === 0) {
    const zero: Point2D = { x: 0, y: 0 };
    return { box: [zero, zero, zero, zero], width: 0, height: 0 };
  }

  // 1. Centroid
  let sumX = 0;
  let sumY = 0;
  for (const p of points) {
    sumX += p.x;
    sumY += p.y;
  }
  const cx = sumX / points.length;
  const cy = sumY / points.length;

  // 2. Second-order central moments for orientation angle
  let u20 = 0;
  let u02 = 0;
  let u11 = 0;
  for (const p of points) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    u20 += dx * dx;
    u02 += dy * dy;
    u11 += dx * dy;
  }

  // Principal axis angle theta
  const theta = 0.5 * Math.atan2(2 * u11, u20 - u02);
  const cosT = Math.cos(theta);
  const sinT = Math.sin(theta);

  // 3. Project points onto rotated coordinate frame
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;

  for (const p of points) {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const u = dx * cosT + dy * sinT;
    const v = -dx * sinT + dy * cosT;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  const boxW = Math.max(1, maxU - minU);
  const boxH = Math.max(1, maxV - minV);

  // 4. Reconstruct 4 corners in original frame:
  // Rotated coordinates: (minU, minV), (maxU, minV), (maxU, maxV), (minU, maxV)
  const localCorners = [
    { u: minU, v: minV },
    { u: maxU, v: minV },
    { u: maxU, v: maxV },
    { u: minU, v: maxV },
  ];

  const corners: Point2D[] = localCorners.map((c) => ({
    x: cx + c.u * cosT - c.v * sinT,
    y: cy + c.u * sinT + c.v * cosT,
  }));

  return {
    box: [corners[0]!, corners[1]!, corners[2]!, corners[3]!],
    width: boxW,
    height: boxH,
  };
}

/**
 * Expands a 4-point polygon outwards according to the DBNet unclip formula:
 * Distance = (Area * unclipRatio) / Perimeter
 */
export function unclipPolygon(box: Polygon4, unclipRatio = 1.6): Polygon4 {
  // Compute perimeter
  let perimeter = 0;
  for (let i = 0; i < 4; i++) {
    const p1 = box[i]!;
    const p2 = box[(i + 1) % 4]!;
    perimeter += Math.hypot(p2.x - p1.x, p2.y - p1.y);
  }

  if (perimeter <= 0) return box;

  // Approximate area using Shoelace formula
  let area = 0;
  for (let i = 0; i < 4; i++) {
    const p1 = box[i]!;
    const p2 = box[(i + 1) % 4]!;
    area += p1.x * p2.y - p2.x * p1.y;
  }
  area = Math.abs(area) * 0.5;

  const distance = (area * unclipRatio) / Math.max(1, perimeter);

  // Compute centroid
  const cx = (box[0].x + box[1].x + box[2].x + box[3].x) / 4;
  const cy = (box[0].y + box[1].y + box[2].y + box[3].y) / 4;

  // Radial expansion from centroid
  const expanded: Point2D[] = box.map((p) => {
    const dx = p.x - cx;
    const dy = p.y - cy;
    const dist = Math.hypot(dx, dy);
    if (dist <= 0) return { x: p.x, y: p.y };
    const scale = (dist + distance) / dist;
    return {
      x: cx + dx * scale,
      y: cy + dy * scale,
    };
  });

  return [expanded[0]!, expanded[1]!, expanded[2]!, expanded[3]!];
}

/**
 * DBNet Post-processing main pipeline:
 * Binarizes probability map, extracts components, filters by score and size, unclips,
 * and scales back to source image coordinate space.
 */
export function postProcessDbNet(
  probData: Float32Array,
  targetWidth: number,
  targetHeight: number,
  srcWidth: number,
  srcHeight: number,
  ratioW: number,
  ratioH: number,
  options: DbNetPostProcessOptions = {}
): DetectedBox[] {
  const thresh = options.thresh ?? 0.3;
  const boxThresh = options.boxThresh ?? 0.6;
  const unclipRatio = options.unclipRatio ?? 1.6;
  const minSize = options.minSize ?? 3;
  const maxCandidates = options.maxCandidates ?? 1000;

  const components = extractConnectedComponents(probData, targetWidth, targetHeight, thresh);
  const detectedBoxes: DetectedBox[] = [];

  for (const comp of components) {
    if (detectedBoxes.length >= maxCandidates) break;

    // Filter by box confidence threshold
    if (comp.meanScore < boxThresh) {
      continue;
    }

    const { box, width, height } = fitOrientedBoundingBox(comp.points);

    // Filter out tiny noise artifacts
    if (Math.min(width, height) < minSize) {
      continue;
    }

    // Unclip expansion
    const unclippedBox = unclipPolygon(box, unclipRatio);

    // Scale back to original image dimensions and clamp
    const scaledPolygon: Point2D[] = unclippedBox.map((p) => ({
      x: Math.max(0, Math.min(srcWidth, Math.round(p.x * ratioW))),
      y: Math.max(0, Math.min(srcHeight, Math.round(p.y * ratioH))),
    }));

    const minX = Math.min(...scaledPolygon.map((p) => p.x));
    const maxX = Math.max(...scaledPolygon.map((p) => p.x));
    const minY = Math.min(...scaledPolygon.map((p) => p.y));
    const maxY = Math.max(...scaledPolygon.map((p) => p.y));

    const bbox: BoundingBox = {
      left: minX,
      top: minY,
      width: Math.max(1, maxX - minX),
      height: Math.max(1, maxY - minY),
    };

    detectedBoxes.push({
      polygon: [scaledPolygon[0]!, scaledPolygon[1]!, scaledPolygon[2]!, scaledPolygon[3]!],
      bbox,
      score: comp.meanScore,
    });
  }

  return detectedBoxes;
}
