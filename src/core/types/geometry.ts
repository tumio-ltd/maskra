/**
 * Geometry and Physical Coordinates Data Models
 * @module maskra/core/types/geometry
 */

/** 2D Point with x and y coordinates */
export interface Point2D {
  x: number;
  y: number;
}

/**
 * Normalized 4-point bounding polygon in clockwise order:
 * [Top-Left, Top-Right, Bottom-Right, Bottom-Left]
 */
export type Polygon4 = [Point2D, Point2D, Point2D, Point2D];

/** Pixel-level physical bounding box */
export interface BoundingBox {
  left: number;
  top: number;
  width: number;
  height: number;
}
