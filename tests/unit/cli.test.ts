/**
 * Unit & Integration Acceptance Tests for Maskra CLI (WP-117 / TC-610)
 * @module tests/unit/cli.test
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import sharp from 'sharp';
import { runCli, buildCliProgram, resolveOutputPath } from '../../src/cli/index.js';
import { MaskraPipeline } from '../../src/core/pipeline/maskra-pipeline.js';
import type { IOcrEngine } from '../../src/core/types/ocr.js';
import { validateAuditSchema } from '../../src/core/audit/audit-generator.js';
import { MaskraError, MaskraErrorCode } from '../../src/core/types/error.js';

describe('WP-117 Maskra CLI Interactive Tool (TC-610)', () => {
  const tempDir = path.join(os.tmpdir(), `maskra_cli_test_${Date.now()}`);

  beforeEach(async () => {
    await fs.mkdir(tempDir, { recursive: true });
  });

  afterEach(async () => {
    try {
      await fs.rm(tempDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup error
    }
  });

  it('WP-117.1: should build Commander program with all required options and aliases', () => {
    const program = buildCliProgram();
    expect(program.name()).toBe('maskra');

    const optionFlags = program.options.map((opt) => opt.flags);
    expect(optionFlags.some((f) => f.includes('-i, --input'))).toBe(true);
    expect(optionFlags.some((f) => f.includes('--file'))).toBe(true);
    expect(optionFlags.some((f) => f.includes('-o, --output'))).toBe(true);
    expect(optionFlags.some((f) => f.includes('-s, --strategy'))).toBe(true);
    expect(optionFlags.some((f) => f.includes('-l, --lang'))).toBe(true);
    expect(optionFlags.some((f) => f.includes('-w, --whitelist'))).toBe(true);
    expect(optionFlags.some((f) => f.includes('-p, --padding-ratio'))).toBe(true);
    expect(optionFlags.some((f) => f.includes('--strict'))).toBe(true);
    expect(optionFlags.some((f) => f.includes('-r, --report'))).toBe(true);
  });

  it('WP-117.1: should resolve default output filename appending _redacted', () => {
    const input = '/data/contracts/life_policy.jpg';
    const output = resolveOutputPath(input);
    expect(output).toBe('/data/contracts/life_policy_redacted.jpg');

    const customOutput = resolveOutputPath(input, '/output/custom.png');
    expect(customOutput).toBe('/output/custom.png');
  });

  it('WP-117.3: should return exit code 0 on --help or -v/--version', async () => {
    const helpExitCode = await runCli(['node', 'maskra', '--help'], true);
    expect(helpExitCode).toBe(0);

    const versionExitCode = await runCli(['node', 'maskra', '--version'], true);
    expect(versionExitCode).toBe(0);
  });

  it('WP-117.3: should return exit code 1 when required input argument is missing', async () => {
    const exitCode = await runCli(['node', 'maskra'], true);
    expect(exitCode).toBe(1);
  });

  it('WP-117.3: should return exit code 1 when input file does not exist', async () => {
    const nonExistentPath = path.join(tempDir, 'does_not_exist.png');
    const exitCode = await runCli(['node', 'maskra', '-i', nonExistentPath], true);
    expect(exitCode).toBe(1);
  });

  it('WP-117.4 & TC-610: should execute single-image policy redaction via CLI and generate audit JSON', async () => {
    // 1. Create realistic synthetic policy image
    const inputImagePath = path.join(tempDir, 'insurance_policy.png');
    const outputImagePath = path.join(tempDir, 'insurance_policy_masked.png');

    await sharp({
      create: {
        width: 800,
        height: 400,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .png()
      .toFile(inputImagePath);

    // 2. Create custom whitelist JSON file
    const customWhitelistPath = path.join(tempDir, 'custom_whitelist.json');
    await fs.writeFile(
      customWhitelistPath,
      JSON.stringify({
        whitelist: ['国寿福终身寿险', '中国平安财产保险股份有限公司'],
      }),
      'utf-8'
    );

    const mockOcrEngine: IOcrEngine = {
      init: vi.fn().mockResolvedValue(undefined),
      dispose: vi.fn().mockResolvedValue(undefined),
      recognize: vi.fn().mockResolvedValue({
        lines: [
          {
            text: '投保人：张伟，身份证号：11010519491231002X，险种：国寿福终身寿险',
            confidence: 0.99,
            bbox: { left: 50, top: 40, width: 650, height: 30 },
            polygon: [
              { x: 50, y: 40 },
              { x: 700, y: 40 },
              { x: 700, y: 70 },
              { x: 50, y: 70 },
            ],
          },
        ],
        imageWidth: 800,
        imageHeight: 400,
        timings: {
          preprocessMs: 2,
          detInferenceMs: 10,
          postprocessMs: 2,
          recInferenceMs: 15,
          totalOcrMs: 29,
        },
      }),
    };
    const pipeline = new MaskraPipeline({ ocrEngine: mockOcrEngine });

    // 3. Execute CLI command with full parameters
    const exitCode = await runCli(
      [
        'node',
        'maskra',
        '--file',
        inputImagePath,
        '-o',
        outputImagePath,
        '-s',
        'black_box',
        '-l',
        'zh',
        '-p',
        '0.04',
        '-w',
        customWhitelistPath,
        '-r',
      ],
      true,
      pipeline
    );

    // 4. Verify Exit Code 0
    expect(exitCode).toBe(0);

    // 5. Verify Output Image was generated on disk
    const outputExists = await fs
      .access(outputImagePath)
      .then(() => true)
      .catch(() => false);
    expect(outputExists).toBe(true);

    const outputStat = await fs.stat(outputImagePath);
    expect(outputStat.size).toBeGreaterThan(0);

    // 6. Verify .maskra_audit.json was generated alongside output image
    const auditJsonPath = path.join(tempDir, 'insurance_policy_masked.maskra_audit.json');
    const auditExists = await fs
      .access(auditJsonPath)
      .then(() => true)
      .catch(() => false);
    expect(auditExists).toBe(true);

    const auditContent = await fs.readFile(auditJsonPath, 'utf-8');
    const parsedAudit = JSON.parse(auditContent) as unknown;

    const validation = validateAuditSchema(parsedAudit);
    expect(validation.valid).toBe(true);
    expect(validation.errors).toHaveLength(0);
  });

  it('TC-611: should output warnings and exit 0 when invalid masks occur in non-strict mode', async () => {
    const inputPath = path.join(tempDir, 'sample.png');
    const outputPath = path.join(tempDir, 'sample_redacted.png');
    await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .png()
      .toFile(inputPath);

    const mockPipeline = {
      redact: vi.fn().mockResolvedValue({
        redactedImageBuffer: Buffer.from('mock_image'),
        masksAppliedCount: 1,
        masksDetectedCount: 2,
        invalidMasksCount: 1,
        warnings: ['Entity ID_CARD: Skipped due to INVALID_COORDINATES_NAN'],
      }),
    } as unknown as MaskraPipeline;

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

    const exitCode = await runCli(
      ['node', 'maskra', '-i', inputPath, '-o', outputPath],
      false,
      mockPipeline
    );

    expect(exitCode).toBe(0);
    expect(mockPipeline.redact).toHaveBeenCalledWith(
      expect.any(Buffer),
      expect.objectContaining({ strict: false })
    );

    const logs = logSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logs).toContain('Warning');
    expect(logs).toContain('SKIPPED due to invalid coordinates');
    expect(logs).toContain('INVALID_COORDINATES_NAN');

    logSpy.mockRestore();
  });

  it('TC-611: should fail with exit code 1 when --strict is passed and invalid coordinates occur', async () => {
    const inputPath = path.join(tempDir, 'strict_sample.png');
    await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .png()
      .toFile(inputPath);

    const mockPipeline = {
      redact: vi.fn().mockRejectedValue(
        new MaskraError(
          'Strict safety gate violation: 1 sensitive region(s) skipped due to invalid bounding boxes',
          MaskraErrorCode.ERR_INCOMPLETE_REDACTION,
          'RENDERING'
        )
      ),
    } as unknown as MaskraPipeline;

    const exitCode = await runCli(
      ['node', 'maskra', '-i', inputPath, '--strict'],
      true,
      mockPipeline
    );

    expect(exitCode).toBe(1);
    expect(mockPipeline.redact).toHaveBeenCalledWith(
      expect.any(Buffer),
      expect.objectContaining({ strict: true })
    );
  });
});
