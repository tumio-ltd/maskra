/**
 * 2D Spatial Key-Value Table Alignment Pairing & Anti-FP Acceptance Suite (WP-106.4, TC-401)
 * Tests multi-column disjoint table pairing, single-character name tolerance, and anti-FP rules.
 */

import { describe, expect, it } from 'vitest';
import { BertNerDetector } from '../../src/core/pii/ner/bert-ner.js';
import { MaskraPipeline } from '../../src/core/pipeline/maskra-pipeline.js';
import type { IOcrEngine, OcrResult, OcrTextLine } from '../../src/core/types/ocr.js';
import { PiiEntityType } from '../../src/core/types/pii.js';

class MockTabularOcrEngine implements IOcrEngine {
  constructor(private lines: OcrTextLine[]) {}

  public async init(): Promise<void> {}

  public async recognize(_imageBuffer: Buffer): Promise<OcrResult> {
    return {
      lines: this.lines,
      imageWidth: 1600,
      imageHeight: 1600,
      durationMs: 5,
    };
  }
}

describe('2D Spatial Key-Value Table Alignment & Anti-FP Acceptance', () => {
  it('should pair horizontally separated key-value cells into CUSTOM policy number and PERSON', async () => {
    const mockLines: OcrTextLine[] = [
      {
        text: '保险单号码',
        bbox: { left: 318, top: 217, width: 123, height: 15 },
        polygon: [
          { x: 318, y: 217 },
          { x: 441, y: 217 },
          { x: 441, y: 232 },
          { x: 318, y: 232 },
        ],
        confidence: 0.99,
      },
      {
        text: '23143450880365372',
        bbox: { left: 770, top: 218, width: 244, height: 12 },
        polygon: [
          { x: 770, y: 218 },
          { x: 1014, y: 218 },
          { x: 1014, y: 230 },
          { x: 770, y: 230 },
        ],
        confidence: 0.99,
      },
      {
        text: '被保险人姓名',
        bbox: { left: 306, top: 545, width: 147, height: 15 },
        polygon: [
          { x: 306, y: 545 },
          { x: 453, y: 545 },
          { x: 453, y: 560 },
          { x: 306, y: 560 },
        ],
        confidence: 0.99,
      },
      {
        text: '谢',
        bbox: { left: 767, top: 540, width: 57, height: 25 },
        polygon: [
          { x: 767, y: 540 },
          { x: 824, y: 540 },
          { x: 824, y: 565 },
          { x: 767, y: 565 },
        ],
        confidence: 0.95,
      },
      {
        text: '身故保险金受益人姓名',
        bbox: { left: 259, top: 1203, width: 241, height: 11 },
        polygon: [
          { x: 259, y: 1203 },
          { x: 500, y: 1203 },
          { x: 500, y: 1214 },
          { x: 259, y: 1214 },
        ],
        confidence: 0.95,
      },
      {
        text: '法定继承人',
        bbox: { left: 768, top: 1200, width: 127, height: 17 },
        polygon: [
          { x: 768, y: 1200 },
          { x: 895, y: 1200 },
          { x: 895, y: 1217 },
          { x: 768, y: 1217 },
        ],
        confidence: 0.99,
      },
    ];

    const mockOcr = new MockTabularOcrEngine(mockLines);
    const pipeline = new MaskraPipeline({ ocrEngine: mockOcr });
    await pipeline.init();

    // Redact dummy 1x1 buffer
    const dummyBuffer = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64'
    );

    const result = await pipeline.redact(dummyBuffer, { generateAuditReport: true });

    // Entities in audit report
    const entities = result.auditRecord?.entities || [];

    // 1. Should have CUSTOM policy number detected
    const policyEnt = entities.find((e) => e.type === PiiEntityType.CUSTOM);
    expect(policyEnt).toBeDefined();
    expect(policyEnt?.box.left).toBe(770);

    // 2. Should have PERSON name detected even for single character '谢'
    const personEnt = entities.find((e) => e.type === PiiEntityType.PERSON);
    expect(personEnt).toBeDefined();
    expect(personEnt?.box.left).toBe(767);

    // 3. '法定继承人' must NOT be in audit entities (must remain exempt)
    const beneficiaryEnt = entities.find((e) => e.box.left === 768);
    expect(beneficiaryEnt).toBeUndefined();
  });

  it('should not falsely detect contract dates or call-to-action company mentions as PII', async () => {
    const ner = new BertNerDetector({ fallbackToRuleEngine: true, modelPath: 'FORCE_FALLBACK' });
    await ner.init();

    expect(ner.detectTextSync('保险合同成立日')).toEqual([]);
    expect(ner.detectTextSync('保险合同生效日')).toEqual([]);
    expect(ner.detectTextSync('保险合同终止日')).toEqual([]);
    expect(ner.detectTextSync('1、拨我公司全国客户服务电话：95522')).toEqual([]);
  });
});
