/**
 * Unit Tests for Seal Topological Exclusion Engine (WP-108.3 / TC-206)
 */

import { describe, it, expect } from 'vitest';
import {
  isBoxInsideSeal,
  filterSealEmbeddedEntities,
  type CircularSeal,
} from '../../src/core/pii/whitelist/seal-topology.js';
import type { OcrTextLine } from '../../src/core/types/ocr.js';
import { PiiEntityType, type DetectedEntity } from '../../src/core/types/pii.js';

describe('WP-108.3 Seal Topological Exclusion Engine (TC-206)', () => {
  const seal: CircularSeal = {
    type: 'circle',
    cx: 800,
    cy: 1200,
    radiusX: 100,
    radiusY: 100,
    color: 'red',
  };

  it('TC-206: should detect whether bounding boxes fall within seal boundaries', () => {
    // Text line centered inside seal: left 750, top 1185, width 100, height 30 -> center: (800, 1200)
    const insideBox = { left: 750, top: 1185, width: 100, height: 30 };
    expect(isBoxInsideSeal(insideBox, seal)).toBe(true);

    // Text line outside seal: left 200, top 400 (document body)
    const outsideBox = { left: 200, top: 400, width: 250, height: 30 };
    expect(isBoxInsideSeal(outsideBox, seal)).toBe(false);
  });

  it('TC-206: should exempt issuing company embedded in red seal while retaining counterparty', () => {
    const textLines: OcrTextLine[] = [
      {
        text: '借款单位：北京星河数码科技有限公司',
        bbox: { left: 100, top: 300, width: 350, height: 30 },
        polygon: [
          { x: 100, y: 300 },
          { x: 450, y: 300 },
          { x: 450, y: 330 },
          { x: 100, y: 330 },
        ],
        confidence: 0.98,
      },
      {
        text: '出资出具方法人签章：北京泰达宏远融资担保有限公司',
        bbox: { left: 720, top: 1180, width: 160, height: 40 }, // Centered right inside red seal at (800, 1200)
        polygon: [
          { x: 720, y: 1180 },
          { x: 880, y: 1180 },
          { x: 880, y: 1220 },
          { x: 720, y: 1220 },
        ],
        confidence: 0.99,
      },
    ];

    const entities: DetectedEntity[] = [
      {
        type: PiiEntityType.ORG,
        text: '北京星河数码科技有限公司',
        startIdx: 5,
        endIdx: 17,
        confidence: 0.98,
        sourceStage: 'STAGE_1_ANCHOR',
      },
      {
        type: PiiEntityType.ORG,
        text: '北京泰达宏远融资担保有限公司',
        startIdx: 10,
        endIdx: 24,
        confidence: 0.99,
        sourceStage: 'STAGE_1_ANCHOR',
      },
    ];

    const { retained, exempted } = filterSealEmbeddedEntities(
      entities,
      textLines,
      [seal]
    );

    // 1. Seal-embedded issuer is successfully exempted
    expect(exempted).toHaveLength(1);
    expect(exempted[0]!.entity.text).toBe('北京泰达宏远融资担保有限公司');
    expect(exempted[0]!.reason).toContain('SEAL_TOPOLOGY_EXEMPT');

    // 2. Private borrower counterparty is retained for physical redaction
    expect(retained).toHaveLength(1);
    expect(retained[0]!.text).toBe('北京星河数码科技有限公司');
  });
});
