import { describe, expect, it } from 'vitest';
import {
  detectColumnGaps,
  orderClockwiseQuad,
  splitGluedQuad,
} from '../../src/core/ocr/polygon_topology.js';
import type { Polygon4 } from '../../src/core/types/geometry.js';

describe('WP-103.3 Polygon Ordering & Anti-Sticking Topology Splitter (RSK-04)', () => {
  describe('orderClockwiseQuad', () => {
    it('should order scrambled quad points into [TL, TR, BR, BL] clockwise format', () => {
      // Input scrambled points: BL, TR, TL, BR
      const scrambled: Polygon4 = [
        { x: 10, y: 50 }, // BL
        { x: 100, y: 10 }, // TR
        { x: 10, y: 10 }, // TL
        { x: 100, y: 50 }, // BR
      ];

      const ordered = orderClockwiseQuad(scrambled);

      expect(ordered[0]).toEqual({ x: 10, y: 10 }); // TL
      expect(ordered[1]).toEqual({ x: 100, y: 10 }); // TR
      expect(ordered[2]).toEqual({ x: 100, y: 50 }); // BR
      expect(ordered[3]).toEqual({ x: 10, y: 50 }); // BL
    });

    it('should maintain clockwise topology on slightly rotated polygons', () => {
      // Polygon rotated by ~3 degrees
      const tilted: Polygon4 = [
        { x: 10, y: 12 }, // TL
        { x: 110, y: 10 }, // TR
        { x: 108, y: 40 }, // BR
        { x: 8, y: 42 }, // BL
      ];

      const ordered = orderClockwiseQuad(tilted);

      expect(ordered[0].x).toBeLessThan(ordered[1].x);
      expect(ordered[0].y).toBeLessThan(ordered[3].y);
      expect(ordered[1].y).toBeLessThan(ordered[2].y);
      expect(ordered[3].x).toBeLessThan(ordered[2].x);
    });
  });

  describe('detectColumnGaps', () => {
    it('should detect whitespace valley between two dense column peaks', () => {
      // 50-pixel profile: Column 1 [10..20], Gap [21..28], Column 2 [29..40]
      const profile = new Array(50).fill(0);
      for (let i = 10; i <= 20; i++) profile[i] = 10;
      for (let i = 29; i <= 40; i++) profile[i] = 10;

      const splits = detectColumnGaps(profile, { minGapWidth: 4, valleyThresh: 0.1 });
      expect(splits).toHaveLength(1);
      // Split point should be in the middle of gap [21..28] ~ 24 or 25
      expect(splits[0]).toBeGreaterThanOrEqual(23);
      expect(splits[0]).toBeLessThanOrEqual(26);
    });

    it('should return empty array if no significant gap exists', () => {
      const flatProfile = new Array(50).fill(10);
      const splits = detectColumnGaps(flatProfile);
      expect(splits).toHaveLength(0);
    });
  });

  describe('splitGluedQuad', () => {
    it('should split 1 glued quad into 2 distinct ordered quads at gap coordinate', () => {
      const wideQuad: Polygon4 = [
        { x: 0, y: 10 },
        { x: 200, y: 10 },
        { x: 200, y: 40 },
        { x: 0, y: 40 },
      ];

      const splitQuads = splitGluedQuad(wideQuad, [100]);

      expect(splitQuads).toHaveLength(2);

      const q1 = splitQuads[0]!;
      expect(q1[0]).toEqual({ x: 0, y: 10 }); // TL
      expect(q1[1]).toEqual({ x: 100, y: 10 }); // TR
      expect(q1[2]).toEqual({ x: 100, y: 40 }); // BR
      expect(q1[3]).toEqual({ x: 0, y: 40 }); // BL

      const q2 = splitQuads[1]!;
      expect(q2[0]).toEqual({ x: 100, y: 10 }); // TL
      expect(q2[1]).toEqual({ x: 200, y: 10 }); // TR
      expect(q2[2]).toEqual({ x: 200, y: 40 }); // BR
      expect(q2[3]).toEqual({ x: 100, y: 40 }); // BL
    });

    it('should leave quad intact if split point is outside valid margin bounds', () => {
      const quad: Polygon4 = [
        { x: 0, y: 10 },
        { x: 100, y: 10 },
        { x: 100, y: 40 },
        { x: 0, y: 40 },
      ];

      // Split point too close to edge (< minWidth)
      const result = splitGluedQuad(quad, [3]);
      expect(result).toHaveLength(1);
      expect(result[0]![1].x).toBe(100);
    });
  });
});
