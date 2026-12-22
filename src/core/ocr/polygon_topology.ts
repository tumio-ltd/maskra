/**
 * Polygon Clockwise Ordering & Anti-Sticking Column Splitter (WP-103.3, RSK-04)
 * Standardizes quad vertex order [TL, TR, BR, BL] and resolves inter-column text gluing
 * @module maskra/core/ocr/polygon_topology
 */

import type { Point2D, Polygon4 } from '../types/geometry.js';

/**
 * Normalizes 4 arbitrary quad points into clockwise order starting from Top-Left:
 * [0: Top-Left, 1: Top-Right, 2: Bottom-Right, 3: Bottom-Left]
 */
export function orderClockwiseQuad(points: Polygon4): Polygon4 {
  // Sort points by y coordinate
  const sortedByY = [...points].sort((a, b) => a.y - b.y);

  // Top two points (lowest y values)
  const topTwo = [sortedByY[0]!, sortedByY[1]!];
  // Bottom two points (highest y values)
  const bottomTwo = [sortedByY[2]!, sortedByY[3]!];

  // Top-Left has smaller x; Top-Right has larger x
  topTwo.sort((a, b) => a.x - b.x);
  const tl = topTwo[0]!;
  const tr = topTwo[1]!;

  // Bottom-Right has larger x; Bottom-Left has smaller x
  bottomTwo.sort((a, b) => b.x - a.x);
  const br = bottomTwo[0]!;
  const bl = bottomTwo[1]!;

  return [tl, tr, br, bl];
}

/**
 * Detects horizontal column gap anomalies in a 1D column projection profile (RSK-04).
 * Identifies inter-column whitespace valleys where two adjacent columns erroneously stick together.
 */
export function detectColumnGaps(
  horizontalProfile: number[],
  options: {
    minGapWidth?: number;
    valleyThresh?: number;
    marginRatio?: number;
  } = {}
): number[] {
  const minGapWidth = options.minGapWidth ?? 4;
  const valleyThresh = options.valleyThresh ?? 0.05;
  const marginRatio = options.marginRatio ?? 0.15; // Ignore outer 15% margins

  const len = horizontalProfile.length;
  if (len < minGapWidth * 3) {
    return [];
  }

  const startIdx = Math.floor(len * marginRatio);
  const endIdx = Math.floor(len * (1 - marginRatio));

  // Find max value in central region to normalize
  let maxVal = 0;
  for (let i = startIdx; i < endIdx; i++) {
    if (horizontalProfile[i]! > maxVal) {
      maxVal = horizontalProfile[i]!;
    }
  }

  if (maxVal <= 0) return [];

  const splitPoints: number[] = [];
  let currentGapStart = -1;

  for (let i = startIdx; i < endIdx; i++) {
    const normVal = horizontalProfile[i]! / maxVal;
    if (normVal <= valleyThresh) {
      if (currentGapStart === -1) {
        currentGapStart = i;
      }
    } else {
      if (currentGapStart !== -1) {
        const gapWidth = i - currentGapStart;
        if (gapWidth >= minGapWidth) {
          // Center of the gap valley
          splitPoints.push(Math.round(currentGapStart + gapWidth / 2));
        }
        currentGapStart = -1;
      }
    }
  }

  if (currentGapStart !== -1) {
    const gapWidth = endIdx - currentGapStart;
    if (gapWidth >= minGapWidth) {
      splitPoints.push(Math.round(currentGapStart + gapWidth / 2));
    }
  }

  return splitPoints;
}

/**
 * Splits a glued polygon across horizontal split points (RSK-04).
 * Transforms 1 stuck multi-column box into N distinct, ordered single-column quads.
 */
export function splitGluedQuad(quad: Polygon4, splitXCoords: number[], minWidth = 8): Polygon4[] {
  if (splitXCoords.length === 0) {
    return [orderClockwiseQuad(quad)];
  }

  const ordered = orderClockwiseQuad(quad);
  const [tl, tr, br, bl] = ordered;

  const widthTop = tr.x - tl.x;
  const widthBottom = br.x - bl.x;

  if (widthTop <= minWidth || widthBottom <= minWidth) {
    return [ordered];
  }

  // Filter valid split points inside [tl.x + minWidth, tr.x - minWidth]
  const validSplits = splitXCoords
    .filter((x) => x > tl.x + minWidth && x < tr.x - minWidth)
    .sort((a, b) => a - b);

  if (validSplits.length === 0) {
    return [ordered];
  }

  const result: Polygon4[] = [];
  let prevTl = tl;
  let prevBl = bl;

  for (const splitX of validSplits) {
    const tTop = Math.max(0, Math.min(1, (splitX - tl.x) / widthTop));
    const tBot = Math.max(0, Math.min(1, (splitX - bl.x) / widthBottom));

    const splitTop: Point2D = {
      x: Math.round(tl.x + tTop * (tr.x - tl.x)),
      y: Math.round(tl.y + tTop * (tr.y - tl.y)),
    };
    const splitBot: Point2D = {
      x: Math.round(bl.x + tBot * (br.x - bl.x)),
      y: Math.round(bl.y + tBot * (br.y - bl.y)),
    };

    result.push([prevTl, splitTop, splitBot, prevBl]);
    prevTl = splitTop;
    prevBl = splitBot;
  }

  // Final remaining quad
  result.push([prevTl, tr, br, prevBl]);

  return result.map(orderClockwiseQuad);
}
