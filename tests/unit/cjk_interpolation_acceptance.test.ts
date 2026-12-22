/**
 * Comprehensive Acceptance Test Suite for CJK Physical Interpolation Engine (WP-109.5)
 * Validates TC-301, sub-pixel physical fit IoU >= 0.96, and zero edge exposure.
 * @module tests/unit/cjk_interpolation_acceptance.test
 */

import { describe, it, expect } from 'vitest';
import {
  CjkInterpolator,
  computeCjkBaselineSpan,
} from '../../src/core/interpolation/cjk-interpolator.js';
import {
  projectSubPolygon,
  polygonToBoundingBox,
  computeBoundingBoxIoU,
} from '../../src/core/interpolation/quad-projector.js';
import type { Polygon4, BoundingBox } from '../../src/core/types/geometry.js';
import { PiiEntityType } from '../../src/core/types/pii.js';

describe('WP-109.5 CJK Physical Interpolation Acceptance Battery (TC-301, TC-309)', () => {
  const interpolator = new CjkInterpolator();

  // TC-301: Sub-pixel CJK Interpolation & Prefix Preservation
  it('TC-301: should accurately extract and mask 李四 without redacting anchor prefix 投保人：', () => {
    // 6 CJK units: 投(0) 保(1) 人(2) ：(3) 李(4) 四(5)
    // Box: left 100, top 200, width 300, height 50 (each CJK char is 50px wide)
    const linePoly: Polygon4 = [
      { x: 100, y: 200 },
      { x: 400, y: 200 },
      { x: 400, y: 250 },
      { x: 100, y: 250 },
    ];
    const text = '投保人：李四';

    // 1. Ground truth physical character box for '李四'
    // '投保人：' occupies 0 to 4 (4 * 50px = 200px -> left 100 to 300)
    // '李四' occupies 4 to 6 (2 * 50px = 100px -> left 300 to 400)
    const groundTruthTargetBox: BoundingBox = {
      left: 300,
      top: 200,
      width: 100,
      height: 50,
    };

    // 2. Perform physical interpolation with strict fit (0% padding)
    const [rawStart, rawEnd] = computeCjkBaselineSpan(text, 4, 6, 0.0);
    const rawMaskPoly = projectSubPolygon(linePoly, rawStart, rawEnd);
    const rawMaskBox = polygonToBoundingBox(rawMaskPoly);

    expect(rawMaskBox).toEqual(groundTruthTargetBox);
    const rawIoU = computeBoundingBoxIoU(rawMaskBox, groundTruthTargetBox);
    expect(rawIoU).toBe(1.0);

    // 3. Perform physical interpolation with standard safety padding (2% margin)
    const [paddedStart, paddedEnd] = computeCjkBaselineSpan(text, 4, 6, 0.02);
    const paddedMaskPoly = projectSubPolygon(linePoly, paddedStart, paddedEnd);
    const paddedMaskBox = polygonToBoundingBox(paddedMaskPoly);

    // Check complete coverage of target character footprint (zero white edge exposure)
    expect(paddedMaskBox.left).toBeLessThanOrEqual(groundTruthTargetBox.left);
    expect(paddedMaskBox.left + paddedMaskBox.width).toBeGreaterThanOrEqual(
      groundTruthTargetBox.left + groundTruthTargetBox.width
    );

    // Check anchor prefix preservation (投保人： ends at x = 300; padded mask does NOT blackout prefix)
    expect(paddedMaskBox.left).toBeGreaterThan(250); // Well clear of 投保人

    // Check IoU >= 0.96 acceptance threshold
    const paddedIoU = computeBoundingBoxIoU(paddedMaskBox, groundTruthTargetBox);
    expect(paddedIoU).toBeGreaterThanOrEqual(0.96);
  });

  // Benchmark: IoU >= 0.96 across 100 diverse Chinese policy text lines
  it('should maintain sub-pixel masking IoU >= 0.96 across 100 synthetic CJK policy lines', () => {
    const surnames = ['赵', '钱', '孙', '李', '周', '吴', '郑', '王', '冯', '陈'];
    const givenNames = ['建国', '晓明', '志强', '文华', '小红', '海涛', '丽丽', '振华'];
    const prefixes = ['投保人姓名：', '被保险人姓名：', '主险受益人：', '法定代理人：'];

    let totalIoU = 0;
    let perfectCoverageCount = 0;

    for (let i = 0; i < 100; i++) {
      const prefix = prefixes[i % prefixes.length]!;
      const surname = surnames[i % surnames.length]!;
      const given = givenNames[i % givenNames.length]!;
      const targetName = `${surname}${given}`;
      const suffix = '（无不良既往症病史记录已签署）';

      const lineText = `${prefix}${targetName}${suffix}`;
      const targetStart = prefix.length;
      const targetEnd = targetStart + targetName.length;

      // Each CJK character is modeled as 36px wide x 32px tall
      const charWidth = 36;
      const charHeight = 32;
      const totalWidth = lineText.length * charWidth;

      const linePoly: Polygon4 = [
        { x: 50, y: 100 },
        { x: 50 + totalWidth, y: 100 },
        { x: 50 + totalWidth, y: 100 + charHeight },
        { x: 50, y: 100 + charHeight },
      ];

      // Ground truth exact character box
      const gtBox: BoundingBox = {
        left: 50 + targetStart * charWidth,
        top: 100,
        width: targetName.length * charWidth,
        height: charHeight,
      };

      // Perform interpolation with safety padding of 1.5%
      const masks = interpolator.interpolateLineEntities(
        linePoly,
        lineText,
        [{ start: targetStart, end: targetEnd, type: PiiEntityType.PERSON }],
        { paddingRatio: 0.015 }
      );

      expect(masks).toHaveLength(1);
      const maskBox = masks[0]!.boundingBox;

      // 1. Verify 100% coverage of target character footprint (zero exposure)
      const isCompletelyCovered =
        maskBox.left <= gtBox.left &&
        maskBox.left + maskBox.width >= gtBox.left + gtBox.width &&
        maskBox.top <= gtBox.top &&
        maskBox.top + maskBox.height >= gtBox.top + gtBox.height;

      if (isCompletelyCovered) {
        perfectCoverageCount++;
      }

      // 2. Measure IoU against ground truth
      const iou = computeBoundingBoxIoU(maskBox, gtBox);
      expect(iou).toBeGreaterThanOrEqual(0.96);
      totalIoU += iou;
    }

    const averageIoU = totalIoU / 100;
    expect(averageIoU).toBeGreaterThanOrEqual(0.96);
    expect(perfectCoverageCount).toBe(100);
  });

  // Affine Inclined Policy Scan Interpolation
  it('should maintain sub-pixel geometric fit on affine inclined text line (3.0 degree skew)', () => {
    // 3 degree tilt text line: cos(3°) ≈ 0.9986, sin(3°) ≈ 0.0523
    const angleRad = (3.0 * Math.PI) / 180;
    const length = 500;
    const height = 40;

    const dx = Math.round(length * Math.cos(angleRad));
    const dy = Math.round(length * Math.sin(angleRad));

    const p0 = { x: 100, y: 200 };
    const p1 = { x: 100 + dx, y: 200 + dy };
    const p2 = { x: 100 + dx, y: 200 + dy + height };
    const p3 = { x: 100, y: 200 + height };
    const inclinedPoly: Polygon4 = [p0, p1, p2, p3];

    const text = '客户住址：北京市海淀区中关村南大街1号';
    const targetStart = 5;
    const targetEnd = 16; // '北京市海淀区中关村南大街1号'

    const masks = interpolator.interpolateLineEntities(
      inclinedPoly,
      text,
      [{ start: targetStart, end: targetEnd, type: PiiEntityType.ADDRESS }],
      { paddingRatio: 0.02 }
    );

    expect(masks).toHaveLength(1);
    const subPoly = masks[0]!.polygon;
    expect(subPoly).toHaveLength(4);

    // Verify sub-polygon preserves the 3° tilt angle along top edge
    const subDx = subPoly[1].x - subPoly[0].x;
    const subDy = subPoly[1].y - subPoly[0].y;
    const subAngle = (Math.atan2(subDy, subDx) * 180) / Math.PI;
    expect(subAngle).toBeCloseTo(3.0, 1);
  });
});
