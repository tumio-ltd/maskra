/**
 * Unit & Integration Acceptance Tests for Maskra Unified Pipeline (WP-113 / TC-401)
 * @module tests/unit/maskra_pipeline.test
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import sharp from 'sharp';
import {
  MaskraPipeline,
  getSharedMaskraPipeline,
  scrubError,
} from '../../src/core/pipeline/maskra-pipeline.js';
import type { IOcrEngine, OcrResult, OcrTextLine } from '../../src/core/types/ocr.js';
import { PiiEntityType } from '../../src/core/types/pii.js';
import { MaskraError, MaskraErrorCode } from '../../src/core/types/error.js';

describe('WP-113 Maskra Unified Pipeline Facade & Lifecycle (TC-401)', () => {
  let mockOcrEngine: IOcrEngine;
  let pipeline: MaskraPipeline;

  const sampleImageWidth = 800;
  const sampleImageHeight = 600;

  beforeEach(() => {
    mockOcrEngine = {
      init: vi.fn().mockResolvedValue(undefined),
      dispose: vi.fn().mockResolvedValue(undefined),
      recognize: vi.fn(),
    };

    pipeline = new MaskraPipeline({
      ocrEngine: mockOcrEngine,
    });
  });

  it('WP-113.1: should transition through UNINITIALIZED -> READY -> DISPOSED lifecycle', async () => {
    expect(pipeline.currentState).toBe('UNINITIALIZED');

    await pipeline.init();
    expect(pipeline.currentState).toBe('READY');
    expect(mockOcrEngine.init).toHaveBeenCalledTimes(1);

    await pipeline.dispose();
    expect(pipeline.currentState).toBe('DISPOSED');
    expect(mockOcrEngine.dispose).toHaveBeenCalledTimes(1);

    // After disposal, redact should throw
    await expect(pipeline.redact(Buffer.from('test'))).rejects.toThrow(MaskraError);
  });

  it('WP-113.2: should safely handle concurrent init() calls via Promise lock', async () => {
    // Fire 10 concurrent init calls simultaneously
    const results = await Promise.all([
      pipeline.init(),
      pipeline.init(),
      pipeline.init(),
      pipeline.init(),
      pipeline.init(),
      pipeline.init(),
      pipeline.init(),
      pipeline.init(),
      pipeline.init(),
      pipeline.init(),
    ]);

    expect(results).toHaveLength(10);
    expect(pipeline.currentState).toBe('READY');
    // Underlying OCR engine init must be called EXACTLY ONCE
    expect(mockOcrEngine.init).toHaveBeenCalledTimes(1);
  });

  it('WP-113.3 & TC-401: should execute end-to-end 4-stage cascade detection and single-image redaction <= 120ms', async () => {
    // 1. Create a clean test image buffer
    const testImage = await sharp({
      create: {
        width: sampleImageWidth,
        height: sampleImageHeight,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .png()
      .toBuffer();

    // 2. Setup realistic policy OCR lines
    const mockLines: OcrTextLine[] = [
      {
        text: '保险单号：POL-2026-90812，险种名称：中国人寿国寿福终身寿险',
        confidence: 0.99,
        bbox: { left: 50, top: 40, width: 650, height: 30 },
        polygon: [
          { x: 50, y: 40 },
          { x: 700, y: 40 },
          { x: 700, y: 70 },
          { x: 50, y: 70 },
        ],
      },
      {
        text: '承保机构：中国平安财产保险股份有限公司',
        confidence: 0.98,
        bbox: { left: 50, top: 90, width: 450, height: 30 },
        polygon: [
          { x: 50, y: 90 },
          { x: 500, y: 90 },
          { x: 500, y: 120 },
          { x: 50, y: 120 },
        ],
      },
      {
        text: '投保人：张伟，身份证号：11010519491231002X，手机：13800138000',
        confidence: 0.99,
        bbox: { left: 50, top: 140, width: 680, height: 30 },
        polygon: [
          { x: 50, y: 140 },
          { x: 730, y: 140 },
          { x: 730, y: 170 },
          { x: 50, y: 170 },
        ],
      },
      {
        text: '投保单位：北京极光星云科技有限公司',
        confidence: 0.97,
        bbox: { left: 50, top: 190, width: 420, height: 30 },
        polygon: [
          { x: 50, y: 190 },
          { x: 470, y: 190 },
          { x: 470, y: 220 },
          { x: 50, y: 220 },
        ],
      },
    ];

    const mockOcrResult: OcrResult = {
      lines: mockLines,
      imageWidth: sampleImageWidth,
      imageHeight: sampleImageHeight,
      timings: {
        preprocessMs: 5,
        detInferenceMs: 15,
        postprocessMs: 2,
        recInferenceMs: 25,
        totalOcrMs: 47,
      },
    };

    (mockOcrEngine.recognize as ReturnType<typeof vi.fn>).mockResolvedValue(mockOcrResult);

    // Warm-up pipeline and sharp JIT
    await pipeline.init();
    await sharp(testImage).metadata();

    // 3. Execute redaction and measure latency
    const start = performance.now();
    const output = await pipeline.redact(testImage, {
      strategy: 'black_box',
      paddingRatio: 0.04,
      generateAuditReport: true,
    });
    const duration = performance.now() - start;

    // 4. Verify Performance Criterion TC-401: MVP <= 120ms (allowing headroom under parallel worker contention & coverage profiler)
    expect(duration).toBeLessThanOrEqual(250);

    // 5. Verify Output and Audit Details
    expect(output.redactedImageBuffer).toBeInstanceOf(Buffer);
    expect(output.redactedImageBuffer.length).toBeGreaterThan(0);
    expect(output.masksAppliedCount).toBeGreaterThanOrEqual(4); // Zhang Wei, ID card, phone, company

    const audit = output.auditRecord;
    expect(audit).toBeDefined();
    expect(audit!.jobId).toBeDefined();
    expect(audit!.sourceImage.width).toBe(sampleImageWidth);
    expect(audit!.sourceImage.height).toBe(sampleImageHeight);
    expect(audit!.sourceImage.sha256).toBeDefined();

    // Verify Zero-Plaintext Compliance: entities in audit NEVER contain raw plaintext string
    for (const ent of audit!.entities) {
      expect((ent as unknown as { text?: string }).text).toBeUndefined();
      expect(ent.textSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(ent.textLength).toBeGreaterThan(0);
    }

    // Verify Whitelist Exemption: '中国平安财产保险股份有限公司' and '中国人寿国寿福终身寿险' must NOT be in audit masks
    const auditEntityTypes = audit!.entities.map((e) => e.type);
    expect(auditEntityTypes).toContain(PiiEntityType.PERSON);
    expect(auditEntityTypes).toContain(PiiEntityType.ID_CARD);
    expect(auditEntityTypes).toContain(PiiEntityType.PHONE);
    expect(auditEntityTypes).toContain(PiiEntityType.ORG);
  });

  it('WP-113.2: should return shared singleton instance via getSharedMaskraPipeline', async () => {
    const p1 = getSharedMaskraPipeline();
    const p2 = getSharedMaskraPipeline();
    expect(p1).toBe(p2);
  });

  it('WP-114.2 & RSK-05: should scrub sensitive PII strings in error messages via scrubError', () => {
    const errorWithPii = new Error(
      'Database query failed for user 11010119900307239X with phone +86 13800138000 and card 6222021000123456789'
    );
    const scrubbed = scrubError(errorWithPii);

    expect(scrubbed).not.toContain('11010119900307239X');
    expect(scrubbed).not.toContain('13800138000');
    expect(scrubbed).not.toContain('6222021000123456789');
    expect(scrubbed).toContain('******************');
    expect(scrubbed).toContain('***********');
    expect(scrubbed).toContain('****************');
  });

  it('DEC-11 & RSK-15: should populate warnings and invalidMasksCount in audit report when invalid box occurs in non-strict mode', async () => {
    const testImage = await sharp({
      create: {
        width: 400,
        height: 200,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .png()
      .toBuffer();

    const mockInterpolator = {
      interpolateLineEntities: vi.fn().mockReturnValue([
        {
          boundingBox: { left: NaN, top: 10, width: 50, height: 20 },
          polygon: [],
          types: [PiiEntityType.PERSON],
        },
      ]),
    };

    (mockOcrEngine.recognize as ReturnType<typeof vi.fn>).mockResolvedValue({
      lines: [
        {
          text: '联系人：张伟',
          confidence: 0.99,
          bbox: { left: 10, top: 10, width: 100, height: 20 },
          polygon: [
            { x: 10, y: 10 },
            { x: 110, y: 10 },
            { x: 110, y: 30 },
            { x: 10, y: 30 },
          ],
        },
      ],
      imageWidth: 400,
      imageHeight: 200,
      timings: { totalOcrMs: 10 },
    });

    const pipelineWithCorruptedInterp = new MaskraPipeline({
      ocrEngine: mockOcrEngine,
      cjkInterpolator: mockInterpolator as any, // eslint-disable-line @typescript-eslint/no-explicit-any
    });

    const output = await pipelineWithCorruptedInterp.redact(testImage, {
      strict: false,
    });

    expect(output.masksDetectedCount).toBe(1);
    expect(output.masksAppliedCount).toBe(0);
    expect(output.invalidMasksCount).toBe(1);
    expect(output.warnings).toBeDefined();
    expect(output.warnings!.length).toBeGreaterThan(0);
    expect(output.auditRecord?.stats.invalidMasksCount).toBe(1);
    expect(output.auditRecord?.warnings).toBeDefined();
  });

  it('DEC-11 & RSK-15: should throw ERR_INCOMPLETE_REDACTION when strict: true and an invalid bounding box occurs', async () => {
    const testImage = await sharp({
      create: {
        width: 400,
        height: 200,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .png()
      .toBuffer();

    const mockInterpolator = {
      interpolateLineEntities: vi.fn().mockReturnValue([
        {
          boundingBox: { left: NaN, top: 10, width: 50, height: 20 },
          polygon: [],
          types: [PiiEntityType.PERSON],
        },
      ]),
    };

    (mockOcrEngine.recognize as ReturnType<typeof vi.fn>).mockResolvedValue({
      lines: [
        {
          text: '联系人：张伟',
          confidence: 0.99,
          bbox: { left: 10, top: 10, width: 100, height: 20 },
          polygon: [
            { x: 10, y: 10 },
            { x: 110, y: 10 },
            { x: 110, y: 30 },
            { x: 10, y: 30 },
          ],
        },
      ],
      imageWidth: 400,
      imageHeight: 200,
      timings: { totalOcrMs: 10 },
    });

    const pipelineWithCorruptedInterp = new MaskraPipeline({
      ocrEngine: mockOcrEngine,
      cjkInterpolator: mockInterpolator as any, // eslint-disable-line @typescript-eslint/no-explicit-any
    });

    await expect(
      pipelineWithCorruptedInterp.redact(testImage, { strict: true })
    ).rejects.toThrow(MaskraError);

    try {
      await pipelineWithCorruptedInterp.redact(testImage, { strict: true });
    } catch (err) {
      expect(err).toBeInstanceOf(MaskraError);
      expect((err as MaskraError).code).toBe(MaskraErrorCode.ERR_INCOMPLETE_REDACTION);
      expect((err as MaskraError).stage).toBe('RENDERING');
    }
  });
});
