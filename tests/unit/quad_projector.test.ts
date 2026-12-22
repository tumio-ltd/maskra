/**
 * Unit Tests for Quad Polygon Baseline Projector (WP-109.1)
 * @module tests/unit/quad_projector.test
 */

import { describe, it, expect } from 'vitest';
import {
  computePolygonBaseline,
  projectSubPolygon,
  polygonToBoundingBox,
  boundingBoxToPolygon,
  computeBoundingBoxIoU,
} from '../../src/core/interpolation/quad-projector.js';
import type { Polygon4, BoundingBox } from '../../src/core/types/geometry.js';

describe('WP-109.1 Quad Polygon Baseline Projector', () => {
  it('should compute metrics for a horizontal rectangular polygon', () => {
    const poly: Polygon4 = [
      { x: 100, y: 50 },
      { x: 500, y: 50 },
      { x: 500, y: 90 },
      { x: 100, y: 90 },
    ];

    const metrics = computePolygonBaseline(poly);
    expect(metrics.topLength).toBe(400);
    expect(metrics.bottomLength).toBe(400);
    expect(metrics.averageLength).toBe(400);
    expect(metrics.leftHeight).toBe(40);
    expect(metrics.rightHeight).toBe(40);
    expect(metrics.averageHeight).toBe(40);
    expect(metrics.angleDegrees).toBeCloseTo(0, 5);
    expect(metrics.tangentUnitVector.x).toBeCloseTo(1, 5);
    expect(metrics.tangentUnitVector.y).toBeCloseTo(0, 5);
    expect(metrics.normalUnitVector.x).toBeCloseTo(0, 5);
    expect(metrics.normalUnitVector.y).toBeCloseTo(1, 5);
  });

  it('should compute metrics for a rotated polygon', () => {
    // 45 degree rotation: dx = 100, dy = 100 -> length = 100 * sqrt(2) ≈ 141.42
    const poly: Polygon4 = [
      { x: 0, y: 0 },
      { x: 100, y: 100 },
      { x: 80, y: 120 },
      { x: -20, y: 20 },
    ];

    const metrics = computePolygonBaseline(poly);
    expect(metrics.angleDegrees).toBeCloseTo(45, 1);
    expect(metrics.averageLength).toBeCloseTo(141.42, 1);
    expect(metrics.tangentUnitVector.x).toBeCloseTo(Math.SQRT1_2, 3);
    expect(metrics.tangentUnitVector.y).toBeCloseTo(Math.SQRT1_2, 3);
  });

  it('should accurately project sub-polygon on horizontal box', () => {
    const poly: Polygon4 = [
      { x: 0, y: 100 },
      { x: 1000, y: 100 },
      { x: 1000, y: 150 },
      { x: 0, y: 150 },
    ];

    // Sub-range: 25% to 75%
    const subPoly = projectSubPolygon(poly, 0.25, 0.75);
    expect(subPoly).toEqual([
      { x: 250, y: 100 },
      { x: 750, y: 100 },
      { x: 750, y: 150 },
      { x: 250, y: 150 },
    ]);
  });

  it('should accurately project sub-polygon on tilted affine polygon', () => {
    const poly: Polygon4 = [
      { x: 100, y: 100 },
      { x: 500, y: 200 }, // dx=400, dy=100
      { x: 490, y: 240 },
      { x: 90, y: 140 },
    ];

    // Sub-range: 0.5 to 1.0 (right half)
    const subPoly = projectSubPolygon(poly, 0.5, 1.0);
    expect(subPoly[0]).toEqual({ x: 300, y: 150 });
    expect(subPoly[1]).toEqual({ x: 500, y: 200 });
    expect(subPoly[2]).toEqual({ x: 490, y: 240 });
    expect(subPoly[3]).toEqual({ x: 290, y: 190 });
  });

  it('should convert polygon to AABB bounding box and back', () => {
    const poly: Polygon4 = [
      { x: 120, y: 80 },
      { x: 340, y: 80 },
      { x: 340, y: 110 },
      { x: 120, y: 110 },
    ];

    const box = polygonToBoundingBox(poly);
    expect(box).toEqual({
      left: 120,
      top: 80,
      width: 220,
      height: 30,
    });

    const reconPoly = boundingBoxToPolygon(box);
    expect(reconPoly).toEqual(poly);
  });

  it('should compute bounding box IoU accurately', () => {
    const boxA: BoundingBox = { left: 0, top: 0, width: 100, height: 100 }; // Area 10000
    const boxB: BoundingBox = { left: 50, top: 0, width: 100, height: 100 }; // Area 10000
    // Intersection: left 50, width 50, top 0, height 100 -> Area 5000
    // Union: 10000 + 10000 - 5000 = 15000
    // IoU: 5000 / 15000 = 1/3 ≈ 0.3333

    const iou = computeBoundingBoxIoU(boxA, boxB);
    expect(iou).toBeCloseTo(1 / 3, 4);

    // Identical boxes -> IoU = 1.0
    expect(computeBoundingBoxIoU(boxA, boxA)).toBe(1.0);

    // Disjoint boxes -> IoU = 0.0
    const boxC: BoundingBox = { left: 200, top: 200, width: 50, height: 50 };
    expect(computeBoundingBoxIoU(boxA, boxC)).toBe(0.0);
  });
});
