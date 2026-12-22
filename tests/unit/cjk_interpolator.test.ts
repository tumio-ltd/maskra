/**
 * Unit Tests for CJK Equal-Width Discrete Physical Interpolator (WP-109.2 / WP-109.3 / WP-109.4)
 * @module tests/unit/cjk_interpolator.test
 */

import { describe, it, expect } from 'vitest';
import {
  CjkInterpolator,
  computeCjkBaselineSpan,
  mergeContiguousIntervals,
  clampPolygonToImage,
  isCjkCharacter,
} from '../../src/core/interpolation/cjk-interpolator.js';
import type { Polygon4 } from '../../src/core/types/geometry.js';
import { PiiEntityType } from '../../src/core/types/pii.js';

describe('WP-109.2 CJK Equal-Width Discrete Interpolator', () => {
  const interpolator = new CjkInterpolator();

  it('should identify CJK ideographs and punctuation accurately', () => {
    expect(isCjkCharacter('中')).toBe(true);
    expect(isCjkCharacter('国')).toBe(true);
    expect(isCjkCharacter('，')).toBe(true); // Fullwidth comma
    expect(isCjkCharacter('：')).toBe(true); // Fullwidth colon
    expect(isCjkCharacter('A')).toBe(false);
    expect(isCjkCharacter('1')).toBe(false);
    expect(isCjkCharacter(':')).toBe(false); // Halfwidth colon
  });

  it('should compute exact equal-width partition for pure CJK text lines', () => {
    // 10 Chinese characters: each character is exactly 10% (0.10) of line width
    const text = '中国人寿财产保险合同';
    expect(text.length).toBe(10);

    // Substring [2, 4) -> '人寿' (without padding)
    const [tStart, tEnd] = computeCjkBaselineSpan(text, 2, 4, 0.0);
    expect(tStart).toBeCloseTo(0.2, 5);
    expect(tEnd).toBeCloseTo(0.4, 5);

    // Substring [4, 8) -> '财产保险' (without padding)
    const [t48Start, t48End] = computeCjkBaselineSpan(text, 4, 8, 0.0);
    expect(t48Start).toBeCloseTo(0.4, 5);
    expect(t48End).toBeCloseTo(0.8, 5);
  });

  it('should merge adjacent contiguous entities separated by <= 1 character', () => {
    // Text: '投保人：张伟 被保人：李四 身份证：11010119900307239X'
    const entities = [
      { start: 4, end: 6, type: PiiEntityType.PERSON }, // '张伟'
      { start: 7, end: 10, type: 'OTHER' }, // Separated by 1 space (start 7 - end 6 = 1) -> merged
      { start: 20, end: 38, type: PiiEntityType.ID_CARD }, // Distant -> separate
    ];

    const merged = mergeContiguousIntervals(entities, 40, 1);
    expect(merged).toHaveLength(2);
    expect(merged[0]!.start).toBe(4);
    expect(merged[0]!.end).toBe(10);
    expect(merged[0]!.types).toContain(PiiEntityType.PERSON);
    expect(merged[0]!.types).toContain('OTHER');

    expect(merged[1]!.start).toBe(20);
    expect(merged[1]!.end).toBe(38);
    expect(merged[1]!.types).toEqual([PiiEntityType.ID_CARD]);
  });

  it('should apply dynamic safety padding and clamp within [0, 1]', () => {
    const text = '合同编号：G90812投保人张伟先生';
    // Substring [12, 14) -> '张伟'
    // With 4% padding (0.04), span width is extended by 4% on each side
    const [tStart, tEnd] = computeCjkBaselineSpan(text, 12, 14, 0.04);
    const [rawStart, rawEnd] = computeCjkBaselineSpan(text, 12, 14, 0.0);

    const spanWidth = rawEnd - rawStart;
    expect(tStart).toBeCloseTo(rawStart - spanWidth * 0.04, 5);
    expect(tEnd).toBeCloseTo(rawEnd + spanWidth * 0.04, 5);
    expect(tStart).toBeGreaterThanOrEqual(0.0);
    expect(tEnd).toBeLessThanOrEqual(1.0);
  });

  it('should clamp physical coordinates to image boundaries', () => {
    const poly: Polygon4 = [
      { x: -10, y: -5 },
      { x: 1050, y: -5 },
      { x: 1050, y: 850 },
      { x: -10, y: 850 },
    ];

    const clamped = clampPolygonToImage(poly, { width: 1000, height: 800 });
    expect(clamped).toEqual([
      { x: 0, y: 0 },
      { x: 1000, y: 0 },
      { x: 1000, y: 800 },
      { x: 0, y: 800 },
    ]);
  });

  it('should interpolate single and multiple line entities via CjkInterpolator', () => {
    const poly: Polygon4 = [
      { x: 100, y: 200 },
      { x: 1100, y: 200 },
      { x: 1100, y: 240 },
      { x: 100, y: 240 },
    ];
    const text = '投保人：张伟（身份证号：11010119900307239X）';

    const entities = [
      { start: 4, end: 6, type: PiiEntityType.PERSON },
      { start: 12, end: 30, type: PiiEntityType.ID_CARD },
    ];

    const masks = interpolator.interpolateLineEntities(poly, text, entities, {
      paddingRatio: 0.04,
      imageBounds: { width: 1920, height: 1080 },
    });

    expect(masks).toHaveLength(2);

    // Person mask
    expect(masks[0]!.types).toContain(PiiEntityType.PERSON);
    expect(masks[0]!.boundingBox.left).toBeGreaterThan(100);
    expect(masks[0]!.boundingBox.width).toBeGreaterThan(0);
    expect(masks[0]!.polygon).toHaveLength(4);

    // ID card mask
    expect(masks[1]!.types).toContain(PiiEntityType.ID_CARD);
    expect(masks[1]!.boundingBox.left).toBeGreaterThan(masks[0]!.boundingBox.left);
  });
});
