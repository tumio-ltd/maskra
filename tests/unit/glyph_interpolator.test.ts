import { describe, expect, it } from 'vitest';
import {
  ASCII_GLYPH_WEIGHTS,
  calculateBoxIoU,
  computeProportionalSpan,
  getGlyphWeight,
  ProportionalGlyphInterpolator,
} from '../../src/core/interpolation/glyph-weights.js';
import type { Polygon4, BoundingBox } from '../../src/core/types/geometry.js';
import { PiiEntityType } from '../../src/core/types/pii.js';

describe('WP-110 Western Proportional Glyph Width Weighting & Sub-pixel Interpolation (TC-302, TC-310, RSK-06)', () => {
  describe('WP-110.1 ASCII Relative Glyph Width Table', () => {
    it('should strictly align with design baseline weights for ultra-wide, narrow and spaces', () => {
      // W/M = 1.0
      expect(ASCII_GLYPH_WEIGHTS['W']).toBe(1.0);
      expect(ASCII_GLYPH_WEIGHTS['M']).toBe(1.0);

      // i/l = 0.28
      expect(ASCII_GLYPH_WEIGHTS['i']).toBe(0.28);
      expect(ASCII_GLYPH_WEIGHTS['l']).toBe(0.28);

      // Space = 0.25
      expect(ASCII_GLYPH_WEIGHTS[' ']).toBe(0.25);
    });

    it('should normalize accented Latin characters via Unicode NFD decomposition', () => {
      // é -> e (0.54)
      expect(getGlyphWeight('é')).toBe(getGlyphWeight('e'));
      // ü -> u (0.56)
      expect(getGlyphWeight('ü')).toBe(getGlyphWeight('u'));
      // ñ -> n (0.56)
      expect(getGlyphWeight('ñ')).toBe(getGlyphWeight('n'));
      // CJK characters return standard square weight 1.0
      expect(getGlyphWeight('保')).toBe(1.0);
      expect(getGlyphWeight('险')).toBe(1.0);
    });

    it('should assign greater weight to W than to i by more than 3x ratio', () => {
      const weightW = getGlyphWeight('W');
      const weightI = getGlyphWeight('i');
      expect(weightW / weightI).toBeGreaterThanOrEqual(3.5);
    });
  });

  describe('WP-110.2 Relative Integral Interpolation for Western Words (TC-302)', () => {
    const interpolator = new ProportionalGlyphInterpolator();

    it('should accurately calculate sub-pixel coordinates for "Insured: William Miller" with IoU >= 0.95 (TC-302, RSK-06)', () => {
      const lineText = 'Insured: William Miller';
      // "Insured: " is 9 characters (length: 9)
      // "William Miller" starts at 9, ends at 23 (length: 14)
      const startIndex = 9;
      const endIndex = 23;

      // Realistic horizontal OCR polygon for line: (x=100, y=50, w=460, h=30)
      const linePolygon: Polygon4 = [
        { x: 100, y: 50 },
        { x: 560, y: 50 },
        { x: 560, y: 80 },
        { x: 100, y: 80 },
      ];

      // Interpolate with standard 4% dynamic padding
      const subPoly = interpolator.interpolateSubPolygon(
        linePolygon,
        lineText,
        startIndex,
        endIndex,
        { paddingRatio: 0.04, boundaryAware: true }
      );

      // Bounding box of the interpolated mask
      const minX = Math.min(...subPoly.map((p) => p.x));
      const maxX = Math.max(...subPoly.map((p) => p.x));
      const minY = Math.min(...subPoly.map((p) => p.y));
      const maxY = Math.max(...subPoly.map((p) => p.y));

      const maskBox: BoundingBox = {
        left: minX,
        top: minY,
        width: maxX - minX,
        height: maxY - minY,
      };

      // Calculate manual ground truth baseline based on glyph widths
      const prefix = lineText.slice(0, startIndex);
      const entity = lineText.slice(startIndex, endIndex);

      let prefixW = 0;
      for (const c of prefix) prefixW += getGlyphWeight(c);
      let entityW = 0;
      for (const c of entity) entityW += getGlyphWeight(c);
      const totalW = prefixW + entityW;

      const expectedStartX = 100 + (prefixW / totalW) * 460;
      const expectedEndX = 100 + ((prefixW + entityW) / totalW) * 460;
      const expectedWidth = expectedEndX - expectedStartX;

      // Theoretical exact ground truth box (expanded slightly by padding)
      const gtBox: BoundingBox = {
        left: Math.round(expectedStartX - expectedWidth * 0.04),
        top: 50,
        width: Math.round(expectedWidth * 1.08),
        height: 30,
      };

      const iou = calculateBoxIoU(maskBox, gtBox);
      expect(iou).toBeGreaterThanOrEqual(0.95);
    });

    it('should eliminate western text margin leakage on mixed international tax ID', () => {
      const lineText = 'Company Tax ID: DE89370400440532013000';
      const startIndex = 16;
      const endIndex = lineText.length;

      const linePolygon: Polygon4 = [
        { x: 50, y: 120 },
        { x: 550, y: 120 },
        { x: 550, y: 150 },
        { x: 50, y: 150 },
      ];

      const subPoly = interpolator.interpolateSubPolygon(
        linePolygon,
        lineText,
        startIndex,
        endIndex
      );

      // Verify mask covers right to the end of the bounding line without truncating the last digits
      const maxX = Math.max(...subPoly.map((p) => p.x));
      expect(maxX).toBeGreaterThanOrEqual(545);
    });
  });

  describe('WP-110.3 Word Boundary Aware Protrusion Padding (RSK-06)', () => {
    it('should automatically append protruding padding at word boundaries', () => {
      const lineText = 'Name: Alexander Smith';
      // Without boundary awareness
      const [startRaw, endRaw] = computeProportionalSpan(lineText, 6, 15, {
        paddingRatio: 0.04,
        boundaryAware: false,
      });

      // With boundary awareness
      const [startAware, endAware] = computeProportionalSpan(lineText, 6, 15, {
        paddingRatio: 0.04,
        boundaryAware: true,
      });

      // Boundary aware span should be wider on both edges to encapsulate ascenders and descenders
      expect(startAware).toBeLessThan(startRaw);
      expect(endAware).toBeGreaterThan(endRaw);
    });

    it('should clamp protruding coordinates within [0, 1] range', () => {
      const lineText = 'Smith';
      const [tStart, tEnd] = computeProportionalSpan(lineText, 0, 5, {
        paddingRatio: 0.1,
        boundaryAware: true,
      });

      expect(tStart).toBeGreaterThanOrEqual(0);
      expect(tEnd).toBeLessThanOrEqual(1.0);
    });
  });

  describe('WP-110.4 Extreme Font Size Invariance (TC-310)', () => {
    const interpolator = new ProportionalGlyphInterpolator();

    it('should maintain physical boundary deviation <= 1.5px across 6pt compact clauses and 24pt large titles (TC-310)', () => {
      const testText = 'Policyholder: Elizabeth Miller';
      const start = 14;
      const end = 30;

      // Scenario A: 6pt compact clause (height ~ 12px, line width ~ 180px)
      const smallPoly: Polygon4 = [
        { x: 10, y: 10 },
        { x: 190, y: 10 },
        { x: 190, y: 22 },
        { x: 10, y: 22 },
      ];

      // Scenario B: 24pt large header (height ~ 48px, line width ~ 720px, exactly 4x scale)
      const largePoly: Polygon4 = [
        { x: 40, y: 40 },
        { x: 760, y: 40 },
        { x: 760, y: 88 },
        { x: 40, y: 88 },
      ];

      const smallMask = interpolator.interpolateSubPolygon(smallPoly, testText, start, end, {
        paddingRatio: 0.0,
        boundaryAware: false,
      });
      const largeMask = interpolator.interpolateSubPolygon(largePoly, testText, start, end, {
        paddingRatio: 0.0,
        boundaryAware: false,
      });

      // Width of small entity
      const smallW = smallMask[1]!.x - smallMask[0]!.x;
      // Width of large entity
      const largeW = largeMask[1]!.x - largeMask[0]!.x;

      // Because large is exactly 4x small (720 / 180 = 4.0), the normalized ratio must be invariant:
      // normalized small = smallW / 180, normalized large = largeW / 720
      const normSmall = smallW / 180;
      const normLarge = largeW / 720;

      // Deviation in pixel space at 6pt resolution must be <= 1.5px
      const pixelDiffAt6pt = Math.abs(normSmall - normLarge) * 180;
      expect(pixelDiffAt6pt).toBeLessThanOrEqual(1.5);
    });

    it('should support batch line entities interpolation and boundary clamping', () => {
      const lineText = 'Driver: John W. Smith, ID: US-994821';
      const entities = [
        { startIdx: 8, endIdx: 21, type: PiiEntityType.PERSON },
        { startIdx: 27, endIdx: 36, type: PiiEntityType.ID_CARD },
      ];

      const linePoly: Polygon4 = [
        { x: 0, y: 100 },
        { x: 500, y: 100 },
        { x: 500, y: 130 },
        { x: 0, y: 130 },
      ];

      const masks = interpolator.interpolateLineEntities(linePoly, lineText, entities, {
        imageBounds: { width: 500, height: 200 },
      });

      expect(masks).toHaveLength(2);
      expect(masks[0]!.types).toContain(PiiEntityType.PERSON);
      expect(masks[1]!.types).toContain(PiiEntityType.ID_CARD);

      for (const m of masks) {
        expect(m.boundingBox.left).toBeGreaterThanOrEqual(0);
        expect(m.boundingBox.left + m.boundingBox.width).toBeLessThanOrEqual(500);
      }
    });
  });
});
