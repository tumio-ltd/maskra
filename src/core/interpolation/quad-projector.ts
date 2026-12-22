/**
 * Quad Polygon Baseline Projector Engine (WP-109.1)
 * Computes tangential and normal baseline projections, affine mapping,
 * and vector interpolation for 4-point OCR bounding polygons.
 * @module maskra/core/interpolation/quad-projector
 */

import type { Point2D, Polygon4, BoundingBox } from '../types/geometry.js';

/** Geometric characteristics of an OCR quadrilateral */
export interface PolygonBaselineMetrics {
  /** Top edge length in pixels */
  topLength: number;
  /** Bottom edge length in pixels */
  bottomLength: number;
  /** Average horizontal physical length */
  averageLength: number;
  /** Left edge height in pixels */
  leftHeight: number;
  /** Right edge height in pixels */
  rightHeight: number;
  /** Average vertical physical height */
  averageHeight: number;
  /** Baseline inclination angle in radians */
  angleRadians: number;
  /** Baseline inclination angle in degrees (-180 to 180) */
  angleDegrees: number;
  /** Unit vector pointing along top baseline direction */
  tangentUnitVector: Point2D;
  /** Unit vector pointing along perpendicular height direction */
  normalUnitVector: Point2D;
}

/**
 * Computes Euclidean distance between two 2D points
 */
export function pointDistance(p1: Point2D, p2: Point2D): number {
  const dx = p2.x - p1.x;
  const dy = p2.y - p1.y;
  return Math.sqrt(dx * dx + dy * dy);
}

/**
 * Linearly interpolates between point a and b with scalar t in [0, 1]
 */
export function lerpPoint(a: Point2D, b: Point2D, t: number): Point2D {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  };
}

/**
 * Validates and computes baseline metrics for a 4-point quadrilateral
 * @param polygon Clockwise vertices: [TL, TR, BR, BL]
 */
export function computePolygonBaseline(polygon: Polygon4): PolygonBaselineMetrics {
  if (polygon.length !== 4) {
    throw new Error(`Invalid polygon: expected 4 points, received ${polygon.length}`);
  }

  const [p0, p1, p2, p3] = polygon;

  const topLength = pointDistance(p0, p1);
  const bottomLength = pointDistance(p3, p2);
  const averageLength = (topLength + bottomLength) / 2;

  const leftHeight = pointDistance(p0, p3);
  const rightHeight = pointDistance(p1, p2);
  const averageHeight = (leftHeight + rightHeight) / 2;

  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const angleRadians = Math.atan2(dy, dx);
  const angleDegrees = (angleRadians * 180) / Math.PI;

  const len = Math.max(1e-6, topLength);
  const tangentUnitVector: Point2D = {
    x: dx / len,
    y: dy / len,
  };

  // Perpendicular downward normal (-dy, dx)
  const normalUnitVector: Point2D = {
    x: -tangentUnitVector.y,
    y: tangentUnitVector.x,
  };

  return {
    topLength,
    bottomLength,
    averageLength,
    leftHeight,
    rightHeight,
    averageHeight,
    angleRadians,
    angleDegrees,
    tangentUnitVector,
    normalUnitVector,
  };
}

/**
 * Projects a normalized sub-range [tStart, tEnd] in [0, 1] onto the 4-point polygon
 * to obtain the sub-polygon mask with integer pixel rounding.
 *
 * @param polygon Source 4-point polygon [TL, TR, BR, BL]
 * @param tStart Normalized start position along baseline [0.0, 1.0]
 * @param tEnd Normalized end position along baseline [0.0, 1.0]
 * @returns 4-point sub-polygon [Q0, Q1, Q2, Q3]
 */
export function projectSubPolygon(
  polygon: Polygon4,
  tStart: number,
  tEnd: number
): Polygon4 {
  const [p0, p1, p2, p3] = polygon;

  const clampedStart = Math.max(0, Math.min(1, tStart));
  const clampedEnd = Math.max(clampedStart, Math.min(1, tEnd));

  const q0 = lerpPoint(p0, p1, clampedStart);
  const q1 = lerpPoint(p0, p1, clampedEnd);
  const q2 = lerpPoint(p3, p2, clampedEnd);
  const q3 = lerpPoint(p3, p2, clampedStart);

  return [
    { x: Math.round(q0.x), y: Math.round(q0.y) },
    { x: Math.round(q1.x), y: Math.round(q1.y) },
    { x: Math.round(q2.x), y: Math.round(q2.y) },
    { x: Math.round(q3.x), y: Math.round(q3.y) },
  ];
}

/**
 * Converts a 4-point polygon into its axis-aligned bounding box (AABB)
 */
export function polygonToBoundingBox(poly: Polygon4): BoundingBox {
  const xs = poly.map((p) => p.x);
  const ys = poly.map((p) => p.y);

  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const maxX = Math.max(...xs);
  const maxY = Math.max(...ys);

  return {
    left: Math.round(minX),
    top: Math.round(minY),
    width: Math.max(1, Math.round(maxX - minX)),
    height: Math.max(1, Math.round(maxY - minY)),
  };
}

/**
 * Converts an axis-aligned bounding box to a clockwise 4-point polygon
 */
export function boundingBoxToPolygon(box: BoundingBox): Polygon4 {
  return [
    { x: box.left, y: box.top },
    { x: box.left + box.width, y: box.top },
    { x: box.left + box.width, y: box.top + box.height },
    { x: box.left, y: box.top + box.height },
  ];
}

/**
 * Computes the Intersection over Union (IoU) between two bounding boxes
 */
export function computeBoundingBoxIoU(boxA: BoundingBox, boxB: BoundingBox): number {
  const x1 = Math.max(boxA.left, boxB.left);
  const y1 = Math.max(boxA.top, boxB.top);
  const x2 = Math.min(boxA.left + boxA.width, boxB.left + boxB.width);
  const y2 = Math.min(boxA.top + boxA.height, boxB.top + boxB.height);

  const intersectionWidth = Math.max(0, x2 - x1);
  const intersectionHeight = Math.max(0, y2 - y1);
  const intersectionArea = intersectionWidth * intersectionHeight;

  const areaA = boxA.width * boxA.height;
  const areaB = boxB.width * boxB.height;
  const unionArea = areaA + areaB - intersectionArea;

  if (unionArea <= 0) {
    return 0;
  }

  return intersectionArea / unionArea;
}
