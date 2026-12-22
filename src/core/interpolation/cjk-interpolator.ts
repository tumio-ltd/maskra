/**
 * CJK Equal-Width Discrete Physical Interpolator (WP-109.2 / WP-109.3 / WP-109.4)
 * Performs sub-pixel character boundary partitioning for CJK text lines,
 * greedy contiguous sub-box merging, dynamic safety padding, and physical boundary clamping.
 * @module maskra/core/interpolation/cjk-interpolator
 */

import type { Polygon4, BoundingBox } from '../types/geometry.js';
import type { PiiEntityType } from '../types/pii.js';
import {
  projectSubPolygon,
  polygonToBoundingBox,
} from './quad-projector.js';

/** Options configuring coordinate interpolation and physical safety margins */
export interface CjkInterpolationOptions {
  /** Dynamic safety padding ratio (default 0.04 = 4% on each side) */
  paddingRatio?: number;
  /** Image boundary constraints for coordinate clamping { width, height } */
  imageBounds?: { width: number; height: number };
  /** Maximum character gap to greedily merge adjacent entity spans (default 1) */
  mergeDistance?: number;
}

/** Interpolated sensitive entity mask containing both physical polygon and AABB box */
export interface InterpolatedMask {
  /** 4-point physical quadrilateral in pixel space */
  polygon: Polygon4;
  /** Axis-aligned bounding box (AABB) */
  boundingBox: BoundingBox;
  /** Start character index in the source text line */
  startIndex: number;
  /** End character index in the source text line (exclusive) */
  endIndex: number;
  /** Target entity types merged into this mask */
  types: Array<PiiEntityType | string>;
  /** Applied normalized baseline span [tStart, tEnd] */
  baselineSpan: [number, number];
}

/**
 * Checks whether a character is a standard CJK ideograph or fullwidth symbol
 */
export function isCjkCharacter(char: string): boolean {
  const code = char.charCodeAt(0);
  // CJK Unified Ideographs & Extension A: 0x4E00-0x9FFF, 0x3400-0x4DBF
  if ((code >= 0x4e00 && code <= 0x9fff) || (code >= 0x3400 && code <= 0x4dbf)) {
    return true;
  }
  // CJK Compatibility Ideographs: 0xF900-0xFAFF
  if (code >= 0xf900 && code <= 0xfaff) {
    return true;
  }
  // Fullwidth Forms & CJK Symbols and Punctuation: 0xFF01-0xFF60, 0x3000-0x303F
  if ((code >= 0xff01 && code <= 0xff60) || (code >= 0x3000 && code <= 0x303f)) {
    return true;
  }
  return false;
}

/**
 * Returns character geometric weight for CJK equal-width layout with standard ASCII halfwidth
 */
export function getCjkCharWeight(char: string): number {
  if (isCjkCharacter(char)) {
    return 1.0;
  }
  const code = char.charCodeAt(0);
  // Fullwidth space
  if (code === 0x3000) {
    return 1.0;
  }
  // Halfwidth space
  if (char === ' ') {
    return 0.35;
  }
  // Halfwidth colon, punctuation, digits
  if (':;,.!?-/\\()[]{}'.includes(char)) {
    return 0.40;
  }
  // Standard ASCII digits and letters
  if (code >= 32 && code <= 126) {
    return 0.55;
  }
  // Fallback default
  return 1.0;
}

/**
 * Computes normalized baseline span [tStart, tEnd] for a substring [startIndex, endIndex)
 * within a text line, optionally applying dynamic safety padding.
 *
 * @param lineText Complete text line
 * @param startIndex Starting character index
 * @param endIndex Ending character index (exclusive)
 * @param paddingRatio Safety padding ratio (e.g. 0.04 = 4%)
 * @returns [tStart, tEnd] normalized to [0, 1]
 */
export function computeCjkBaselineSpan(
  lineText: string,
  startIndex: number,
  endIndex: number,
  paddingRatio = 0.04
): [number, number] {
  if (lineText.length === 0) {
    return [0, 0];
  }

  const safeStart = Math.max(0, Math.min(startIndex, lineText.length));
  const safeEnd = Math.max(safeStart, Math.min(endIndex, lineText.length));

  if (safeStart === safeEnd) {
    return [0, 0];
  }

  // 1. Calculate weights and total weight
  const weights: number[] = [];
  let totalWeight = 0;
  for (let i = 0; i < lineText.length; i++) {
    const w = getCjkCharWeight(lineText[i]!);
    weights.push(w);
    totalWeight += w;
  }

  if (totalWeight <= 0) {
    totalWeight = 1.0;
  }

  // 2. Prefix weight sums
  let startWeightSum = 0;
  for (let i = 0; i < safeStart; i++) {
    startWeightSum += weights[i]!;
  }

  let spanWeight = 0;
  for (let i = safeStart; i < safeEnd; i++) {
    spanWeight += weights[i]!;
  }

  const rawStart = startWeightSum / totalWeight;
  const rawEnd = (startWeightSum + spanWeight) / totalWeight;

  // 3. Dynamic safety padding: expand by +- paddingRatio * spanWidth
  const spanWidth = rawEnd - rawStart;
  const delta = spanWidth * paddingRatio;

  const paddedStart = Math.max(0, rawStart - delta);
  const paddedEnd = Math.min(1.0, rawEnd + delta);

  return [paddedStart, paddedEnd];
}

/**
 * Clamps polygon coordinates to within physical image boundaries [0, width] and [0, height]
 */
export function clampPolygonToImage(
  polygon: Polygon4,
  bounds?: { width: number; height: number }
): Polygon4 {
  if (
    !bounds ||
    typeof bounds.width !== 'number' ||
    typeof bounds.height !== 'number' ||
    Number.isNaN(bounds.width) ||
    Number.isNaN(bounds.height) ||
    bounds.width <= 0 ||
    bounds.height <= 0
  ) {
    return polygon;
  }

  return polygon.map((pt) => ({
    x: Math.max(0, Math.min(bounds.width, pt.x)),
    y: Math.max(0, Math.min(bounds.height, pt.y)),
  })) as Polygon4;
}

/**
 * Merges overlapping or adjacent entity intervals
 * (If distance between entity A and entity B is <= mergeDistance, combine them into one span)
 */
export function mergeContiguousIntervals<T extends { start: number; end: number; type?: string }>(
  intervals: T[],
  lineLength: number,
  mergeDistance = 1
): Array<{ start: number; end: number; types: string[] }> {
  if (intervals.length === 0) {
    return [];
  }

  // 1. Sanitize and sort intervals by start index ascending
  const sanitized = intervals
    .map((item) => ({
      start: Math.max(0, Math.min(item.start, lineLength)),
      end: Math.max(0, Math.min(item.end, lineLength)),
      type: item.type ?? 'PII',
    }))
    .filter((item) => item.end > item.start)
    .sort((a, b) => a.start - b.start);

  if (sanitized.length === 0) {
    return [];
  }

  // 2. Greedy interval merge
  const merged: Array<{ start: number; end: number; types: string[] }> = [];
  let current = {
    start: sanitized[0]!.start,
    end: sanitized[0]!.end,
    types: [sanitized[0]!.type],
  };

  for (let i = 1; i < sanitized.length; i++) {
    const next = sanitized[i]!;
    // If next entity begins within mergeDistance of current entity end
    if (next.start <= current.end + mergeDistance) {
      current.end = Math.max(current.end, next.end);
      if (!current.types.includes(next.type)) {
        current.types.push(next.type);
      }
    } else {
      merged.push(current);
      current = {
        start: next.start,
        end: next.end,
        types: [next.type],
      };
    }
  }
  merged.push(current);

  return merged;
}

/**
 * CJK Physical Coordinate Interpolator
 */
export class CjkInterpolator {
  private readonly defaultPaddingRatio: number;
  private readonly defaultMergeDistance: number;

  public constructor(options?: CjkInterpolationOptions) {
    this.defaultPaddingRatio = options?.paddingRatio ?? 0.04;
    this.defaultMergeDistance = options?.mergeDistance ?? 1;
  }

  /**
   * Interpolates a sub-polygon for an individual entity span within a text line
   */
  public interpolateSubPolygon(
    polygon: Polygon4,
    lineText: string,
    startIndex: number,
    endIndex: number,
    options?: CjkInterpolationOptions
  ): Polygon4 {
    const paddingRatio = options?.paddingRatio ?? this.defaultPaddingRatio;
    const [tStart, tEnd] = computeCjkBaselineSpan(lineText, startIndex, endIndex, paddingRatio);
    const subPoly = projectSubPolygon(polygon, tStart, tEnd);

    return clampPolygonToImage(subPoly, options?.imageBounds);
  }

  /**
   * Interpolates all sensitive entities across a single OCR line,
   * merging contiguous entities and computing high-precision sub-polygons and AABBs.
   */
  public interpolateLineEntities(
    polygon: Polygon4,
    lineText: string,
    rawEntities: Array<{ start: number; end: number; type?: PiiEntityType | string }>,
    options?: CjkInterpolationOptions
  ): InterpolatedMask[] {
    if (rawEntities.length === 0 || lineText.length === 0) {
      return [];
    }

    const mergeDist = options?.mergeDistance ?? this.defaultMergeDistance;
    const paddingRatio = options?.paddingRatio ?? this.defaultPaddingRatio;

    // 1. Merge overlapping and adjacent spans
    const mergedSpans = mergeContiguousIntervals(rawEntities, lineText.length, mergeDist);

    // 2. Project each merged span onto the line polygon
    return mergedSpans.map((span) => {
      const [tStart, tEnd] = computeCjkBaselineSpan(
        lineText,
        span.start,
        span.end,
        paddingRatio
      );

      const rawSubPoly = projectSubPolygon(polygon, tStart, tEnd);
      const clampedPoly = clampPolygonToImage(rawSubPoly, options?.imageBounds);
      const boundingBox = polygonToBoundingBox(clampedPoly);

      return {
        polygon: clampedPoly,
        boundingBox,
        startIndex: span.start,
        endIndex: span.end,
        types: span.types,
        baselineSpan: [tStart, tEnd],
      };
    });
  }
}
