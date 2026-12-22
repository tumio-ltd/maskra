/**
 * Official Seal Topological Exclusion Engine (WP-108.3 / TC-206)
 * Detects circular and elliptical endorsing seal geometries and excludes embedded corporate
 * issuer names from visual redaction, preventing destructive blackouts on legal seals.
 * @module maskra/core/pii/whitelist/seal-topology
 */

import type { BoundingBox } from '../../types/geometry.js';
import type { OcrTextLine } from '../../types/ocr.js';
import type { DetectedEntity } from '../../types/pii.js';

/** Geometry of a circular or elliptical official seal */
export interface CircularSeal {
  type: 'circle' | 'ellipse';
  /** Centroid X coordinate */
  cx: number;
  /** Centroid Y coordinate */
  cy: number;
  /** Horizontal radius in pixels */
  radiusX: number;
  /** Vertical radius in pixels (equals radiusX for circle) */
  radiusY: number;
  /** Characteristic ink color */
  color?: 'red' | 'blue' | 'black';
}

/**
 * Tests whether a bounding box resides within or substantially intersects an official seal
 * using normalized elliptical distance: ((x - cx) / rx)^2 + ((y - cy) / ry)^2 <= margin
 * @param box Target bounding box of text or entity
 * @param seal Circular or elliptical seal geometry
 * @param marginFactor Safety tolerance factor (default 1.15 to account for perimeter characters)
 * @returns true if the box is geometrically embedded in the seal
 */
export function isBoxInsideSeal(
  box: BoundingBox,
  seal: CircularSeal,
  marginFactor = 1.15
): boolean {
  const boxCenterX = box.left + box.width / 2;
  const boxCenterY = box.top + box.height / 2;

  const dx = (boxCenterX - seal.cx) / seal.radiusX;
  const dy = (boxCenterY - seal.cy) / seal.radiusY;

  const normalizedDistSq = dx * dx + dy * dy;
  return normalizedDistSq <= marginFactor;
}

/**
 * Tests whether a bounding box resides within any known seal
 */
export function isInsideAnySeal(
  box: BoundingBox,
  seals: CircularSeal[],
  marginFactor = 1.15
): boolean {
  for (const seal of seals) {
    if (isBoxInsideSeal(box, seal, marginFactor)) {
      return true;
    }
  }
  return false;
}

/**
 * Filters detected entities based on seal topology exclusion rules (TC-206).
 * Any corporate entity whose corresponding OCR text line is embedded within an endorsing seal
 * is automatically exempted from redaction.
 * @param entities Array of detected sensitive entities
 * @param textLines Array of OCR text lines with physical bounding boxes
 * @param seals Detected circular or elliptical seals in the document
 * @returns Array of filtered entities excluding seal-embedded issuer names
 */
export function filterSealEmbeddedEntities(
  entities: DetectedEntity[],
  textLines: OcrTextLine[],
  seals: CircularSeal[]
): {
  retained: DetectedEntity[];
  exempted: Array<{ entity: DetectedEntity; seal: CircularSeal; reason: string }>;
} {
  if (seals.length === 0 || textLines.length === 0 || entities.length === 0) {
    return { retained: entities, exempted: [] };
  }

  const retained: DetectedEntity[] = [];
  const exempted: Array<{ entity: DetectedEntity; seal: CircularSeal; reason: string }> = [];

  for (const entity of entities) {
    // Find text line containing this entity
    const matchingLine = textLines.find(
      (line) => line.text.includes(entity.text)
    );

    let isExemptBySeal = false;
    if (matchingLine) {
      for (const seal of seals) {
        if (isBoxInsideSeal(matchingLine.bbox, seal)) {
          isExemptBySeal = true;
          exempted.push({
            entity,
            seal,
            reason: `SEAL_TOPOLOGY_EXEMPT: Entity "${entity.text}" resides within endorsing seal boundary at (${seal.cx}, ${seal.cy})`,
          });
          break;
        }
      }
    }

    if (!isExemptBySeal) {
      retained.push(entity);
    }
  }

  return { retained, exempted };
}
