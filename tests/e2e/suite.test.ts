/**
 * Centralized End-to-End Full Lifecycle Acceptance Test Suite (WP-127.1, DoD 1)
 * Validates the complete pipeline execution chain:
 * Document Reading -> OCR Recognition -> 4-Stage Cascade PII Detection ->
 * Sub-Pixel Polygon Interpolation -> Irreversible Pixel Rendering -> Audit JSON Generation.
 * @module tests/e2e/suite.test
 */

import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { MaskraPipeline } from '../../src/core/pipeline/maskra-pipeline.js';
import type { IOcrEngine } from '../../src/core/types/ocr.js';
import { PiiEntityType } from '../../src/core/types/pii.js';

describe('WP-127.1 Centralized E2E Full Lifecycle Suite (DoD 1)', () => {
  it('should execute complete pipeline lifecycle: Read -> OCR -> PII -> Interpolate -> Render -> Audit', async () => {
    // 1. Step 1: Document Buffer Creation / Reading (Simulation of High-Density Policy)
    const baseWidth = 1200;
    const baseHeight = 1600;
    const rawImageBuffer = await sharp({
      create: {
        width: baseWidth,
        height: baseHeight,
        channels: 3,
        background: { r: 250, g: 250, b: 250 },
      },
    })
      .png()
      .toBuffer();

    expect(rawImageBuffer.length).toBeGreaterThan(1000);

    // 2. Step 2 & 3: OCR Recognition & Cascade PII Detection Mock Engine
    const mockOcrEngine: IOcrEngine = {
      init: async () => {},
      dispose: async () => {},
      recognize: async () => ({
        lines: [
          {
            text: '中国人寿保险股份有限公司 保险单',
            confidence: 0.99,
            bbox: { left: 100, top: 100, width: 400, height: 30 },
            polygon: [
              { x: 100, y: 100 },
              { x: 500, y: 100 },
              { x: 500, y: 130 },
              { x: 100, y: 130 },
            ],
          },
          {
            text: '投保人：张祥 身份证：110101199003072391',
            confidence: 0.995,
            bbox: { left: 100, top: 180, width: 600, height: 30 },
            polygon: [
              { x: 100, y: 180 },
              { x: 700, y: 180 },
              { x: 700, y: 210 },
              { x: 100, y: 210 },
            ],
          },
          {
            text: '联系电话：13800138000 保单号：POL-2026-987654',
            confidence: 0.988,
            bbox: { left: 100, top: 250, width: 650, height: 30 },
            polygon: [
              { x: 100, y: 250 },
              { x: 750, y: 250 },
              { x: 750, y: 280 },
              { x: 100, y: 280 },
            ],
          },
        ],
        imageWidth: baseWidth,
        imageHeight: baseHeight,
        durationMs: 15,
      }),
    };

    const pipeline = new MaskraPipeline({
      ocrEngine: mockOcrEngine,
    });

    // 3. Step 4, 5 & 6: Execute Full Pipeline Redaction & Audit
    const result = await pipeline.redact(rawImageBuffer, {
      strategy: 'black_box',
      profile: 'insurance_policy',
      corporateExemptionLevel: 'strict',
      whitelist: ['中国人寿保险股份有限公司'],
      paddingRatio: 0.04,
      generateAuditReport: true,
    });

    // --- Validation: Step 5 Pixel-Level Irreversible Rendering ---
    expect(result.redactedImageBuffer).toBeInstanceOf(Buffer);
    expect(result.redactedImageBuffer.length).toBeGreaterThan(0);
    expect(result.masksAppliedCount).toBeGreaterThanOrEqual(3);

    // Verify metadata of redacted output
    const meta = await sharp(result.redactedImageBuffer).metadata();
    expect(meta.width).toBe(baseWidth);
    expect(meta.height).toBe(baseHeight);
    expect(meta.exif).toBeUndefined(); // Metadata stripped for zero-leakage compliance

    // --- Validation: Step 6 Cryptographic Compliance Audit Report ---
    const audit = result.auditRecord;
    expect(audit).toBeDefined();
    if (!audit) throw new Error('Audit record must exist');

    expect(audit.engineVersion).toBeDefined();
    expect(audit.jobId).toMatch(/^job_/);
    expect(audit.generatedAt).toBeDefined();

    // Source image SHA-256 fingerprint verification
    expect(audit.sourceImage.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(audit.sourceImage.width).toBe(baseWidth);
    expect(audit.sourceImage.height).toBe(baseHeight);

    // Entities detection verification
    expect(audit.stats.totalEntitiesFound).toBeGreaterThanOrEqual(3);
    expect(audit.stats.totalMasksApplied).toBeGreaterThanOrEqual(3);

    // Zero-Plaintext Rule Verification (PIPL / RSK-05 / RSK-09)
    for (const entity of audit.entities) {
      expect((entity as Record<string, unknown>).text).toBeUndefined();
      expect((entity as Record<string, unknown>).rawText).toBeUndefined();
      expect(entity.textSha256).toMatch(/^[a-f0-9]{64}$/);
      expect(entity.textLength).toBeGreaterThan(0);
      expect(entity.confidence).toBeGreaterThan(0.5);
    }

    // Corporate entity exemption check: "中国人寿" should NOT be masked due to whitelist & SRL
    const orgMasks = audit.entities.filter((e) => e.type === PiiEntityType.ORG);
    expect(orgMasks).toHaveLength(0);

    // Clean up
    await pipeline.dispose();
    sharp.cache(false);
  });
});
