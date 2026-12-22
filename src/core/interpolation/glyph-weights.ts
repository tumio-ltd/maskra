/**
 * Western Proportional Glyph Width Weighting and Sub-pixel Interpolator (WP-110, RSK-06, TC-302, TC-310)
 * Provides ASCII relative character width quantification, integral projection,
 * word-boundary aware ±4% protrusion padding, and extreme font size invariance.
 * @module maskra/core/interpolation/glyph-weights
 */

import type { Polygon4, BoundingBox } from '../types/geometry.js';
import type {
  ICoordinateInterpolator,
  DetectedEntity,
  RedactionMask,
  SupportedLanguage,
  PiiEntityType,
} from '../types/pii.js';
import type { OcrTextLine } from '../types/ocr.js';
import type { InterpolatedMask } from './cjk-interpolator.js';
import { projectSubPolygon, polygonToBoundingBox } from './quad-projector.js';

/**
 * Built-in ASCII relative character width weight table (normalized with standard CJK ideograph = 1.0).
 * Implements WP-110.1:
 * - W/M: 1.0
 * - i/l: 0.28
 * - Space: 0.25
 */
export const ASCII_GLYPH_WEIGHTS: Readonly<Record<string, number>> = {
  // Ultra-wide uppercase (W/M = 1.0)
  W: 1.0,
  M: 1.0,
  w: 0.75,
  m: 0.85,
  '@': 0.95,
  '%': 0.9,
  '&': 0.85,

  // Narrow & ultra-narrow characters (i/l = 0.28)
  i: 0.28,
  l: 0.28,
  I: 0.3,
  '!': 0.26,
  ':': 0.26,
  ';': 0.26,
  '.': 0.24,
  ',': 0.24,
  "'": 0.2,
  '"': 0.3,
  '|': 0.26,
  '`': 0.22,

  // Whitespace (Space = 0.25)
  ' ': 0.25,
  '\t': 0.5,

  // Narrow lowercase and symbols
  t: 0.35,
  f: 0.33,
  j: 0.3,
  r: 0.38,
  '(': 0.35,
  ')': 0.35,
  '[': 0.35,
  ']': 0.35,
  '{': 0.35,
  '}': 0.35,
  '/': 0.4,
  '\\': 0.4,
  '-': 0.35,
  _: 0.5,
  '+': 0.55,
  '=': 0.55,
  '<': 0.55,
  '>': 0.55,
  '#': 0.65,
  $: 0.6,
  '^': 0.45,
  '*': 0.45,
  '~': 0.55,
  '?': 0.45,

  // Digits (proportional standard)
  '0': 0.55,
  '1': 0.42,
  '2': 0.55,
  '3': 0.55,
  '4': 0.55,
  '5': 0.55,
  '6': 0.55,
  '7': 0.55,
  '8': 0.55,
  '9': 0.55,

  // Regular lowercase (0.50 ~ 0.56)
  a: 0.54,
  b: 0.56,
  c: 0.52,
  d: 0.56,
  e: 0.54,
  g: 0.56,
  h: 0.56,
  k: 0.52,
  n: 0.56,
  o: 0.56,
  p: 0.56,
  q: 0.56,
  s: 0.5,
  u: 0.56,
  v: 0.52,
  x: 0.52,
  y: 0.52,
  z: 0.5,

  // Regular uppercase (0.65 ~ 0.78)
  A: 0.72,
  B: 0.7,
  C: 0.72,
  D: 0.74,
  E: 0.68,
  F: 0.65,
  G: 0.76,
  H: 0.75,
  J: 0.5,
  K: 0.72,
  L: 0.62,
  N: 0.75,
  O: 0.78,
  P: 0.68,
  Q: 0.78,
  R: 0.72,
  S: 0.66,
  T: 0.66,
  U: 0.74,
  V: 0.7,
  X: 0.7,
  Y: 0.68,
  Z: 0.66,
};

/**
 * Returns geometric proportional weight of a character with Unicode NFD diacritics support.
 */
export function getGlyphWeight(char: string): number {
  if (ASCII_GLYPH_WEIGHTS[char] !== undefined) {
    return ASCII_GLYPH_WEIGHTS[char]!;
  }

  // Unicode NFD decomposition for accented Latin characters (e.g. é -> e, ü -> u, ñ -> n)
  const normalized = char.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  if (normalized.length > 0 && normalized !== char) {
    return getGlyphWeight(normalized.charAt(0));
  }

  const code = char.charCodeAt(0);

  // Fullwidth space
  if (code === 0x3000) {
    return 1.0;
  }

  // ASCII printable characters default
  if (code >= 32 && code <= 126) {
    return code >= 65 && code <= 90 ? 0.72 : 0.55;
  }

  // Fullwidth forms
  if (code >= 0xff01 && code <= 0xff60) {
    return 1.0;
  }

  // CJK Unified Ideographs & standard Chinese characters
  return 1.0;
}

export interface ProportionalSpanOptions {
  /** Safety padding ratio (default: 0.04 = 4% on each side) */
  paddingRatio?: number;
  /** Whether to apply word-boundary aware compensation for ascenders/descenders */
  boundaryAware?: boolean;
}

/**
 * Calculates normalized baseline coordinates [tStart, tEnd] in [0, 1] using relative integral weights.
 */
export function computeProportionalSpan(
  lineText: string,
  startIndex: number,
  endIndex: number,
  options?: ProportionalSpanOptions
): [number, number] {
  if (lineText.length === 0) {
    return [0, 0];
  }

  const safeStart = Math.max(0, Math.min(startIndex, lineText.length));
  const safeEnd = Math.max(safeStart, Math.min(endIndex, lineText.length));

  if (safeStart === safeEnd) {
    return [0, 0];
  }

  const paddingRatio = options?.paddingRatio ?? 0.04;
  const boundaryAware = options?.boundaryAware ?? true;

  // 1. Calculate weights and total weight integral
  const weights: number[] = new Array(lineText.length);
  let totalWeight = 0;
  for (let i = 0; i < lineText.length; i++) {
    const w = getGlyphWeight(lineText.charAt(i));
    weights[i] = w;
    totalWeight += w;
  }

  if (totalWeight <= 0) {
    totalWeight = 1.0;
  }

  // 2. Relative integral sum for [0, safeStart) and [safeStart, safeEnd)
  let startWeightSum = 0;
  for (let i = 0; i < safeStart; i++) {
    startWeightSum += weights[i]!;
  }

  let entityWeightSum = 0;
  for (let i = safeStart; i < safeEnd; i++) {
    entityWeightSum += weights[i]!;
  }

  let tStart = startWeightSum / totalWeight;
  let tEnd = (startWeightSum + entityWeightSum) / totalWeight;

  // 3. Dynamic safety padding: ±4%
  const spanWidth = tEnd - tStart;
  let padStart = spanWidth * paddingRatio;
  let padEnd = spanWidth * paddingRatio;

  // 4. Word-boundary aware protruding compensation (WP-110.3 / RSK-06)
  if (boundaryAware) {
    // If start is preceded by space, colon, or line boundary, add 20% extra padding to prevent slant leakage
    const prevChar = safeStart > 0 ? lineText.charAt(safeStart - 1) : '';
    if (safeStart === 0 || /[\s:：,，.-]/.test(prevChar)) {
      padStart *= 1.25;
    }
    // If end is followed by space, punctuation, or line boundary, add 20% extra padding
    const nextChar = safeEnd < lineText.length ? lineText.charAt(safeEnd) : '';
    if (safeEnd === lineText.length || /[\s:：,，.-]/.test(nextChar)) {
      padEnd *= 1.25;
    }
  }

  tStart = Math.max(0, tStart - padStart);
  tEnd = Math.min(1.0, tEnd + padEnd);

  return [tStart, tEnd];
}

/**
 * Calculates Intersection over Union (IoU) between two bounding boxes.
 */
export function calculateBoxIoU(boxA: BoundingBox, boxB: BoundingBox): number {
  const x1 = Math.max(boxA.left, boxB.left);
  const y1 = Math.max(boxA.top, boxB.top);
  const x2 = Math.min(boxA.left + boxA.width, boxB.left + boxB.width);
  const y2 = Math.min(boxA.top + boxA.height, boxB.top + boxB.height);

  const interWidth = Math.max(0, x2 - x1);
  const interHeight = Math.max(0, y2 - y1);
  const interArea = interWidth * interHeight;

  const areaA = boxA.width * boxA.height;
  const areaB = boxB.width * boxB.height;
  const unionArea = areaA + areaB - interArea;

  if (unionArea <= 0) return 0;
  return interArea / unionArea;
}

/**
 * High-precision Western and Alphanumeric Proportional Glyph Interpolator
 */
export class ProportionalGlyphInterpolator implements ICoordinateInterpolator {
  private readonly defaultPaddingRatio = 0.04;

  /**
   * Implements ICoordinateInterpolator interface contract
   */
  public interpolate(
    line: OcrTextLine,
    entity: DetectedEntity,
    options?: { paddingRatio?: number; lang?: SupportedLanguage }
  ): RedactionMask {
    const polygon: Polygon4 = line.polygon ?? [
      { x: line.bbox.left, y: line.bbox.top },
      { x: line.bbox.left + line.bbox.width, y: line.bbox.top },
      { x: line.bbox.left + line.bbox.width, y: line.bbox.top + line.bbox.height },
      { x: line.bbox.left, y: line.bbox.top + line.bbox.height },
    ];
    const subPoly = this.interpolateSubPolygon(
      polygon,
      line.text,
      entity.startIdx,
      entity.endIdx,
      { paddingRatio: options?.paddingRatio ?? this.defaultPaddingRatio }
    );
    const targetBox = polygonToBoundingBox(subPoly);
    return {
      targetBox,
      entityType: entity.type,
      strategy: 'black_box',
      padding: Math.round(
        targetBox.width * (options?.paddingRatio ?? this.defaultPaddingRatio)
      ),
    };
  }

  /**
   * Interpolates sub-polygon for an entity substring within a text line.
   */
  public interpolateSubPolygon(
    linePolygon: Polygon4,
    lineText: string,
    startIndex: number,
    endIndex: number,
    options?: ProportionalSpanOptions
  ): Polygon4 {
    const [tStart, tEnd] = computeProportionalSpan(
      lineText,
      startIndex,
      endIndex,
      options ?? { paddingRatio: this.defaultPaddingRatio }
    );
    return projectSubPolygon(linePolygon, tStart, tEnd);
  }

  /**
   * Interpolates and merges multiple sensitive entities on a single text line.
   */
  public interpolateLineEntities(
    linePolygon: Polygon4,
    lineText: string,
    rawEntities: Array<{
      startIdx: number;
      endIdx: number;
      type: PiiEntityType | string;
    }>,
    options?: ProportionalSpanOptions & {
      mergeDistance?: number;
      imageBounds?: { width: number; height: number };
    }
  ): InterpolatedMask[] {
    if (!rawEntities || rawEntities.length === 0 || lineText.length === 0) {
      return [];
    }

    const mergeDist = options?.mergeDistance ?? 1;

    // 1. Sanitize & sort entities
    const validEntities = rawEntities
      .map((e) => ({
        start: Math.max(0, Math.min(e.startIdx, lineText.length)),
        end: Math.max(0, Math.min(e.endIdx, lineText.length)),
        type: e.type,
      }))
      .filter((e) => e.end > e.start)
      .sort((a, b) => a.start - b.start);

    if (validEntities.length === 0) {
      return [];
    }

    // 2. Greedy merge of adjacent or overlapping spans
    const mergedSpans: Array<{
      start: number;
      end: number;
      types: Array<PiiEntityType | string>;
    }> = [];

    let current = {
      start: validEntities[0]!.start,
      end: validEntities[0]!.end,
      types: [validEntities[0]!.type],
    };

    for (let i = 1; i < validEntities.length; i++) {
      const next = validEntities[i]!;
      if (next.start <= current.end + mergeDist) {
        current.end = Math.max(current.end, next.end);
        if (!current.types.includes(next.type)) {
          current.types.push(next.type);
        }
      } else {
        mergedSpans.push(current);
        current = {
          start: next.start,
          end: next.end,
          types: [next.type],
        };
      }
    }
    mergedSpans.push(current);

    // 3. Project each merged span to physical quadrilateral & bounding box
    const results: InterpolatedMask[] = [];

    for (const span of mergedSpans) {
      const [tStart, tEnd] = computeProportionalSpan(
        lineText,
        span.start,
        span.end,
        options
      );

      const subPolygon = projectSubPolygon(linePolygon, tStart, tEnd);
      let bbox = polygonToBoundingBox(subPolygon);

      // Clamp to image bounds if configured
      if (options?.imageBounds) {
        const maxX = options.imageBounds.width;
        const maxY = options.imageBounds.height;
        const clampedLeft = Math.max(0, Math.min(bbox.left, maxX));
        const clampedTop = Math.max(0, Math.min(bbox.top, maxY));
        const clampedW = Math.max(0, Math.min(bbox.width, maxX - clampedLeft));
        const clampedH = Math.max(0, Math.min(bbox.height, maxY - clampedTop));
        bbox = { left: clampedLeft, top: clampedTop, width: clampedW, height: clampedH };
      }

      results.push({
        polygon: subPolygon,
        boundingBox: bbox,
        startIndex: span.start,
        endIndex: span.end,
        types: span.types,
        baselineSpan: [tStart, tEnd],
      });
    }

    return results;
  }
}
