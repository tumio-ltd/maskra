import { describe, expect, it } from 'vitest';
import {
  extractConnectedComponents,
  fitOrientedBoundingBox,
  postProcessDbNet,
  unclipPolygon,
} from '../../src/core/ocr/dbnet_postprocessor.js';
import type { Point2D, Polygon4 } from '../../src/core/types/geometry.js';

describe('WP-103.2 DBNet Contour Post-Processing & Extraction', () => {
  describe('extractConnectedComponents', () => {
    it('should identify distinct high-probability text regions', () => {
      const width = 20;
      const height = 20;
      const probData = new Float32Array(width * height);

      // Region 1: [2..6, 2..6] with prob 0.9
      for (let y = 2; y <= 6; y++) {
        for (let x = 2; x <= 6; x++) {
          probData[y * width + x] = 0.9;
        }
      }

      // Region 2: [12..16, 12..16] with prob 0.8
      for (let y = 12; y <= 16; y++) {
        for (let x = 12; x <= 16; x++) {
          probData[y * width + x] = 0.8;
        }
      }

      const components = extractConnectedComponents(probData, width, height, 0.3);
      expect(components).toHaveLength(2);
      expect(components[0]!.meanScore).toBeCloseTo(0.9, 1);
      expect(components[1]!.meanScore).toBeCloseTo(0.8, 1);
    });

    it('should ignore noise regions below thresh', () => {
      const width = 10;
      const height = 10;
      const probData = new Float32Array(width * height).fill(0.1);

      const components = extractConnectedComponents(probData, width, height, 0.3);
      expect(components).toHaveLength(0);
    });
  });

  describe('fitOrientedBoundingBox & unclipPolygon', () => {
    it('should fit oriented bounding box for rectangular point cluster', () => {
      const points: Point2D[] = [];
      for (let y = 10; y <= 30; y++) {
        for (let x = 20; x <= 80; x++) {
          points.push({ x, y });
        }
      }

      const { box, width, height } = fitOrientedBoundingBox(points);
      expect(box).toHaveLength(4);
      expect(width).toBeGreaterThanOrEqual(58);
      expect(height).toBeGreaterThanOrEqual(18);
    });

    it('should expand polygon outward via unclip formula', () => {
      const originalBox: Polygon4 = [
        { x: 10, y: 10 },
        { x: 50, y: 10 },
        { x: 50, y: 30 },
        { x: 10, y: 30 },
      ];

      const unclipped = unclipPolygon(originalBox, 1.6);
      expect(unclipped).toHaveLength(4);

      // Centroid stays centered, corners expand
      const origWidth = originalBox[1].x - originalBox[0].x;
      const unclippedWidth = unclipped[1].x - unclipped[0].x;
      expect(unclippedWidth).toBeGreaterThan(origWidth);
    });
  });

  describe('postProcessDbNet End-to-End', () => {
    it('should transform probability map into scaled, bounded DetectedBox array', () => {
      const targetW = 64;
      const targetH = 64;
      const srcW = 320;
      const srcH = 320;
      const ratioW = 5.0; // 320 / 64
      const ratioH = 5.0;

      const probData = new Float32Array(targetW * targetH);
      // Simulate text line at [10..40, 20..28]
      for (let y = 20; y <= 28; y++) {
        for (let x = 10; x <= 40; x++) {
          probData[y * targetW + x] = 0.95;
        }
      }

      const boxes = postProcessDbNet(probData, targetW, targetH, srcW, srcH, ratioW, ratioH, {
        boxThresh: 0.6,
        thresh: 0.3,
      });

      expect(boxes.length).toBe(1);
      const detected = boxes[0]!;
      expect(detected.score).toBeGreaterThanOrEqual(0.9);
      expect(detected.bbox.left).toBeGreaterThanOrEqual(0);
      expect(detected.bbox.top).toBeGreaterThanOrEqual(0);
      expect(detected.bbox.left + detected.bbox.width).toBeLessThanOrEqual(srcW);
      expect(detected.bbox.top + detected.bbox.height).toBeLessThanOrEqual(srcH);
    });
  });
});
