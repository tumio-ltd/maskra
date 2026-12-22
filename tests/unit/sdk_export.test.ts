/**
 * Acceptance Tests for npm TypeScript SDK Public API Exports & Pure Memory Execution (WP-118 / DEC-06)
 * Verifies public symbol availability, clean consumer importability, pure in-memory redaction (zero disk I/O),
 * and TypeScript declaration integrity.
 * @module tests/unit/sdk_export.test
 */

import { describe, it, expect, vi } from 'vitest';
import sharp from 'sharp';
import fs from 'node:fs';
import path from 'node:path';

// Import directly from the SDK top-level public barrel
import {
  MASKRA_VERSION,
  MaskraPipeline,
  getSharedMaskraPipeline,
  scrubError,
  BackpressureBatchScheduler,
  BertNerDetector,
  ProportionalGlyphInterpolator,
  CjkInterpolator,
  PiiEntityType,
  MaskraErrorCode,
  MaskraError,
  WhitelistBus,
  getSharedWhitelistBus,
  disambiguateCorporateEntities,
  generateAuditRecord,
  generateBatchAuditReport,
} from '../../src/index.js';

describe('WP-118 npm TypeScript SDK Public API & Open-Source Packaging (DEC-06)', () => {
  it('WP-118.1: should export all public contracts, classes, and helper utilities', () => {
    // 1. Version constant
    expect(MASKRA_VERSION).toBe('0.1.0');

    // 2. Core pipeline facade and factory
    expect(MaskraPipeline).toBeDefined();
    expect(typeof MaskraPipeline).toBe('function');
    expect(typeof getSharedMaskraPipeline).toBe('function');

    // 3. Security and scrubbing
    expect(typeof scrubError).toBe('function');
    expect(MaskraError).toBeDefined();
    expect(MaskraErrorCode.ERR_IMAGE_DECODE_FAILED).toBe('ERR_IMAGE_DECODE_FAILED');

    // 4. Batch scheduling & memory backpressure
    expect(BackpressureBatchScheduler).toBeDefined();
    expect(typeof BackpressureBatchScheduler).toBe('function');

    // 5. NER semantic detector
    expect(BertNerDetector).toBeDefined();
    expect(typeof BertNerDetector).toBe('function');

    // 6. Coordinate interpolators
    expect(ProportionalGlyphInterpolator).toBeDefined();
    expect(CjkInterpolator).toBeDefined();

    // 7. Whitelist & SRL disambiguation
    expect(WhitelistBus).toBeDefined();
    expect(typeof getSharedWhitelistBus).toBe('function');
    expect(typeof disambiguateCorporateEntities).toBe('function');

    // 8. Audit generators
    expect(typeof generateAuditRecord).toBe('function');
    expect(typeof generateBatchAuditReport).toBe('function');

    // 9. All 18 PiiEntityTypes are defined
    const entities = Object.values(PiiEntityType);
    expect(entities).toContain(PiiEntityType.PERSON);
    expect(entities).toContain(PiiEntityType.ID_CARD);
    expect(entities).toContain(PiiEntityType.PHONE);
    expect(entities).toContain(PiiEntityType.EMAIL);
    expect(entities).toContain(PiiEntityType.CREDIT_CARD);
    expect(entities).toContain(PiiEntityType.USCC);
    expect(entities).toContain(PiiEntityType.PASSPORT);
    expect(entities).toContain(PiiEntityType.ORG);
    expect(entities).toContain(PiiEntityType.IBAN);
    expect(entities.length).toBe(18);
  });

  it('WP-118.2: should execute pure in-memory Buffer redaction with zero temporary disk files', async () => {
    // Track any file creation in current working directory
    const cwdBefore = fs.readdirSync(process.cwd());

    // Create a 200x100 white PNG in memory
    const inMemoryBuffer = await sharp({
      create: {
        width: 200,
        height: 100,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .png()
      .toBuffer();

    const mockOcr = {
      init: vi.fn().mockResolvedValue(undefined),
      dispose: vi.fn().mockResolvedValue(undefined),
      recognize: vi.fn().mockResolvedValue({
        lines: [
          {
            text: '投保人：李四 身份证：11010119900307239X',
            confidence: 0.98,
            bbox: { left: 10, top: 10, width: 180, height: 20 },
            polygon: [
              { x: 10, y: 10 },
              { x: 190, y: 10 },
              { x: 190, y: 30 },
              { x: 10, y: 30 },
            ],
          },
        ],
        inferenceTimeMs: 2,
      }),
    };

    const pipeline = new MaskraPipeline({ ocrEngine: mockOcr });
    await pipeline.init();

    // Pure in-memory Buffer redaction
    const output = await pipeline.redact(inMemoryBuffer, {
      strategy: 'black_box',
      generateAuditReport: true,
    });

    // Verification
    expect(output.redactedImageBuffer).toBeInstanceOf(Buffer);
    expect(output.redactedImageBuffer.length).toBeGreaterThan(0);
    expect(output.masksAppliedCount).toBeGreaterThan(0);
    expect(output.auditRecord?.entities.length).toBeGreaterThan(0);

    // Verify zero new files created in CWD
    const cwdAfter = fs.readdirSync(process.cwd());
    expect(cwdAfter.sort()).toEqual(cwdBefore.sort());

    await pipeline.dispose();
  });

  it('WP-118.3 & WP-118.4: should provide valid compiled declarations and open-source packaging files', () => {
    const root = process.cwd();

    // 1. Open Source Community Files
    expect(fs.existsSync(path.join(root, 'LICENSE'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'PRIVACY.md'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'SECURITY.md'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'CONTRIBUTING.md'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'CODE_OF_CONDUCT.md'))).toBe(true);
    expect(fs.existsSync(path.join(root, '.github/workflows/oss-publish.yml'))).toBe(true);
    if (fs.existsSync(path.join(root, 'apps/desktop'))) {
      expect(fs.existsSync(path.join(root, '.github/workflows/sync-to-public-oss.yml'))).toBe(true);
    }

    // 2. MIT License Content Validation
    const licenseText = fs.readFileSync(path.join(root, 'LICENSE'), 'utf-8');
    expect(licenseText).toContain('MIT License');
    expect(licenseText).toContain('Copyright (c) 2026 Tumio Ltd.');

    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8')) as {
      name: string;
      license: string;
      publishConfig?: { access?: string; provenance?: boolean };
    };
    expect(pkg.name).toBe('maskra');
    expect(pkg.license).toBe('MIT');
    expect(pkg.publishConfig).toEqual({ access: 'public', provenance: true });

    // 3. Compiled Output Validation
    const distIndexDts = path.join(root, 'dist/index.d.ts');
    if (fs.existsSync(distIndexDts)) {
      const dtsContent = fs.readFileSync(distIndexDts, 'utf-8');
      expect(dtsContent).toContain('export * from');
      expect(dtsContent).toContain('MASKRA_VERSION');
    }
  });
});
