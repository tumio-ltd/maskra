import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { calculateQuadGeometry, warpAndNormalizeTextLine } from '../../src/core/ocr/text_warper.js';
import type { Polygon4 } from '../../src/core/types/geometry.js';

describe('WP-104.1 Affine Perspective Warp & Height Normalization (48px)', () => {
  describe('calculateQuadGeometry', () => {
    it('should compute zero angle and accurate dimensions for horizontal quad', () => {
      const quad: Polygon4 = [
        { x: 10, y: 20 },
        { x: 110, y: 20 },
        { x: 110, y: 40 },
        { x: 10, y: 40 },
      ];

      const geom = calculateQuadGeometry(quad);
      expect(geom.width).toBe(100);
      expect(geom.height).toBe(20);
      expect(geom.angleDeg).toBeCloseTo(0, 1);
      expect(geom.angleRad).toBeCloseTo(0, 1);
    });

    it('should compute inclination angle for tilted text quads', () => {
      // 45 degree tilt
      const tilted: Polygon4 = [
        { x: 0, y: 0 },
        { x: 10, y: 10 },
        { x: 5, y: 15 },
        { x: -5, y: 5 },
      ];

      const geom = calculateQuadGeometry(tilted);
      expect(Math.abs(geom.angleDeg)).toBeCloseTo(45, 1);
    });
  });

  describe('warpAndNormalizeTextLine', () => {
    it('should extract quad and normalize to fixed height 48px with NCHW float32 tensor', async () => {
      // Create a 400x300 white image with a dark rectangle simulating text
      const imageBuffer = await sharp({
        create: {
          width: 400,
          height: 300,
          channels: 3,
          background: { r: 255, g: 255, b: 255 },
        },
      })
        .composite([
          {
            input: await sharp({
              create: {
                width: 150,
                height: 25,
                channels: 3,
                background: { r: 0, g: 0, b: 0 },
              },
            })
              .png()
              .toBuffer(),
            left: 50,
            top: 50,
          },
        ])
        .png()
        .toBuffer();

      const quad: Polygon4 = [
        { x: 50, y: 50 },
        { x: 200, y: 50 },
        { x: 200, y: 75 },
        { x: 50, y: 75 },
      ];

      const result = await warpAndNormalizeTextLine(imageBuffer, quad);

      expect(result.targetHeight).toBe(48);
      expect(result.targetWidth).toBeGreaterThanOrEqual(32);
      expect(result.cropWidth).toBe(150);
      expect(result.cropHeight).toBe(25);

      const tensor = result.tensor;
      expect(tensor.type).toBe('float32');
      expect(tensor.dims).toEqual([1, 3, 48, result.targetWidth]);

      const data = tensor.data as Float32Array;
      // All values should be normalized between -1.0 and 1.0
      for (let i = 0; i < Math.min(100, data.length); i++) {
        expect(data[i]).toBeGreaterThanOrEqual(-1.01);
        expect(data[i]).toBeLessThanOrEqual(1.01);
      }
    });
  });
});
