/**
 * Gate 5 MIT Core Branch & Edge-Case Coverage Suite (P1-3-1)
 * Exercises uncovered error/fallback/config branches across profile-loader, native-loader,
 * security/scrubber, AnchorTrieDetector, and RegexPiiEngine.
 * @module tests/unit/mit_core_coverage_gate.test
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { resolveProfile } from '../../src/core/profile/profile-loader.js';
import {
  getCandidateNativeDirs,
  isCompiledBinary,
  loadNativeAddon,
  resolveNativeBindingPath,
} from '../../src/core/utils/native-loader.js';
import { scrubError, scrubText, secureLog } from '../../src/core/security/scrubber.js';
import { MaskraError, MaskraErrorCode } from '../../src/core/types/error.js';
import { AnchorTrieDetector } from '../../src/core/pii/anchors/anchor-trie-arbiter.js';
import { RegexPiiEngine } from '../../src/core/pii/regex/engine.js';
import { validateAuditSchema } from '../../src/core/audit/audit-generator.js';
import { SemanticVaultManager } from '../../src/core/vault/semantic-vault.js';
import {
  startMaskraHttpServer,
  type MaskraHttpServerHandle,
} from '../../src/cli/http-server.js';
import type { IMaskraPipeline } from '../../src/core/types/pipeline.js';
import type { IOcrEngine, OcrTextLine } from '../../src/core/types/ocr.js';
import { MaskraPipeline } from '../../src/core/pipeline/maskra-pipeline.js';
import { PiiEntityType } from '../../src/core/types/pii.js';

function makeLine(text: string): OcrTextLine {
  return {
    text,
    confidence: 0.99,
    bbox: { left: 0, top: 0, width: 200, height: 24 },
    polygon: [
      { x: 0, y: 0 },
      { x: 200, y: 0 },
      { x: 200, y: 24 },
      { x: 0, y: 24 },
    ],
  };
}

describe('Gate 5 MIT Core Branch Coverage Suite (P1-3-1)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    delete process.env['MASKRA_NATIVE_DIR'];
    delete process.env['MASKRA_STANDALONE'];
    delete process.env['MASKRA_SECURE_LOG'];
    vi.restoreAllMocks();
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir && fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it('resolves profiles from builtin IDs, custom objects, JSON files, and invalid fallbacks', () => {
    expect(resolveProfile(undefined)).toBeNull();
    expect(resolveProfile('insurance_policy')?.profileId).toBe('insurance_policy');
    expect(resolveProfile('nonexistent_profile_id')).toBeNull();

    const customObj = { profileId: 'custom_1', activeEntities: ['PERSON'] };
    expect(resolveProfile(customObj)?.profileId).toBe('custom_1');
    expect(resolveProfile({ profileId: 'broken' })).toBeNull();

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maskra-profile-'));
    tempDirs.push(tmpDir);

    const validJsonPath = path.join(tmpDir, 'valid-profile.json');
    fs.writeFileSync(
      validJsonPath,
      JSON.stringify({ profileId: 'disk_profile', activeEntities: ['ID_CARD'] })
    );
    expect(resolveProfile(validJsonPath)?.profileId).toBe('disk_profile');

    const badJsonPath = path.join(tmpDir, 'bad-profile.json');
    fs.writeFileSync(badJsonPath, '{invalid-json');
    expect(resolveProfile(badJsonPath)).toBeNull();
  });

  it('resolves native binding candidates, env overrides, and handles dlopen failures cleanly', () => {
    process.env['MASKRA_STANDALONE'] = '1';
    expect(isCompiledBinary()).toBe(true);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maskra-native-'));
    tempDirs.push(tmpDir);
    process.env['MASKRA_NATIVE_DIR'] = tmpDir;

    const dirs = getCandidateNativeDirs();
    expect(dirs).toContain(path.resolve(tmpDir));

    const fakeAddon = path.join(tmpDir, 'mock_maskra_addon.node');
    fs.writeFileSync(fakeAddon, 'not-an-elf-shared-object');

    const resolved = resolveNativeBindingPath('mock_maskra_addon.node');
    expect(resolved.bindingPath).toBe(fakeAddon);
    expect(() => loadNativeAddon(fakeAddon)).toThrow(/\[NativeLoader\] Failed to dlopen/);

    expect(() => resolveNativeBindingPath('definitely_missing_addon_xyz.node')).toThrow(
      /\[NativeLoader\] Cannot find native binding/
    );
  });

  it('scrubs MaskraError, forced-secure errors, circular JSON objects, and secureLog output', () => {
    expect(scrubText('')).toBe('');
    process.env['MASKRA_SECURE_LOG'] = '1';

    const anchored = scrubText('user: 李四 email: sec@maskra.dev phone: 13800138000 plate: 沪A-K8899');
    expect(anchored).not.toContain('李四');
    expect(anchored).not.toContain('13800138000');
    expect(anchored).not.toContain('沪A-K8899');

    const maskedErr = new MaskraError(
      'Failed on ID 310101199001011234',
      MaskraErrorCode.ERR_INCOMPLETE_REDACTION,
      'STAGE_4_RENDERER'
    );
    const maskedOut = scrubError(maskedErr);
    expect(maskedOut).toContain('ERR_INCOMPLETE_REDACTION');
    expect(maskedOut).not.toContain('310101199001011234');

    expect(scrubError('Contact 13900139000 directly')).not.toContain('13900139000');
    expect(scrubError(new Error('Raw 13900139000 stack leak'), true)).toBe(
      '[ERROR] Raw *********** stack leak'
    );
    expect(scrubError({ phone: '13900139000' })).not.toContain('13900139000');

    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(typeof scrubError(circular)).toBe('string');

    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    secureLog('Customer phone 13800138000', 'email a@b.com', new Error('ID 310101199001011234'), 42);
    expect(logSpy).toHaveBeenCalledTimes(1);
    const callArgs = logSpy.mock.calls[0]!.map(String).join(' ');
    expect(callArgs).not.toContain('13800138000');
    expect(callArgs).not.toContain('310101199001011234');
  });

  it('exercises AnchorTrieDetector and RegexPiiEngine async/batch interfaces and whitelist loading', async () => {
    const anchorDetector = new AnchorTrieDetector();
    await anchorDetector.loadWhitelist('["李四"]');
    await anchorDetector.loadWhitelist('王五, 赵六');
    await anchorDetector.loadWhitelist(['钱七']);

    const line1 = makeLine('投保人: 李四 投保人: 周明');
    const singleAnchor = await anchorDetector.detect(line1);
    expect(singleAnchor.some((e) => e.text === '李四')).toBe(false);
    const anchorBatch = await anchorDetector.detectBatch([line1]);
    expect(anchorBatch.size).toBe(1);

    const regexEngine = new RegexPiiEngine(['keep@public.org']);
    await regexEngine.loadWhitelist('["exempt@public.org"]');
    await regexEngine.loadWhitelist('13800001111, 13800002222');

    const line2 = makeLine('ID 310101198108120313 email a@b.co phone 13800001111 keep@public.org');
    const regexSingle = await regexEngine.detect(line2);
    expect(regexSingle.some((e) => e.text === '310101198108120313')).toBe(true);
    expect(regexSingle.some((e) => e.text === '13800001111')).toBe(false);
    expect(regexSingle.some((e) => e.text === 'keep@public.org')).toBe(false);

    const regexBatch = await regexEngine.detectBatch([line2]);
    expect(regexBatch.get(line2)?.length).toBeGreaterThan(0);
  });

  it('covers validateAuditSchema validation failures across single and batch audit reports', () => {
    expect(validateAuditSchema(null).valid).toBe(false);

    const invalidBatch = validateAuditSchema({
      jobId: '',
      generatedAt: 'not-a-date',
      engineVersion: 'bad',
      totalProcessed: -1,
      totalFailed: -1,
      records: 'not-array',
    });
    expect(invalidBatch.valid).toBe(false);
    expect(invalidBatch.errors.length).toBeGreaterThanOrEqual(5);

    const missingSrc = validateAuditSchema({
      jobId: 'j1',
      generatedAt: new Date().toISOString(),
      engineVersion: '0.1.0',
      entities: 'bad',
    });
    expect(missingSrc.valid).toBe(false);

    const invalidEntity = validateAuditSchema({
      jobId: 'j2',
      generatedAt: new Date().toISOString(),
      engineVersion: '0.1.0',
      sourceImage: { fileName: 123, sha256: 'short', width: 0, height: 0 },
      entities: [{ type: '', textSha256: 'bad', textLength: 0, text: 'LEAKED' }],
    });
    expect(invalidEntity.valid).toBe(false);
    expect(invalidEntity.errors.some((e) => e.includes('CRITICAL VIOLATION'))).toBe(true);
  });

  it('exercises SemanticVaultManager eviction, empty-text, and unknown placeholder paths plus HTTP error branches', async () => {
    const vault = new SemanticVaultManager({ maxSessions: 2 });
    const s1 = vault.redactText({ sessionId: 'sess-1', text: 'Clean text without PII' });
    expect(s1.entityCount).toBe(0);
    expect(s1.placeholderSummary).toEqual([]);

    vault.redactText({ sessionId: 'sess-2', text: 'Phone: 13800138000' });
    vault.redactText({ sessionId: 'sess-3', text: 'Email: test@maskra.dev' });
    // sess-1 evicted by FIFO cap (maxSessions=2)
    expect(vault.destroySession('sess-1')).toBe(false);

    // Corporate SRL paths in detectTextPiiEntities / redactText (exempt issuer vs non-exempt party)
    const corpVault = new SemanticVaultManager();
    const srlText =
      '承保公司: 中国平安财产保险股份有限公司\n投保企业: 上海星辰科技有限公司 投保人: 郑飞';
    const strictCorp = corpVault.redactText({
      sessionId: 'corp-strict',
      text: srlText,
      profile: 'commercial_contract',
      corporateExemptionLevel: 'strict',
    });
    expect(strictCorp.entityCount).toBeGreaterThan(0);

    const balancedCorp = corpVault.redactText({
      sessionId: 'corp-balanced',
      text: srlText,
      profile: 'insurance_policy',
      corporateExemptionLevel: 'balanced',
    });
    expect(balancedCorp.maskedText).toContain('[PERSON_1]');

    // Reuse session & exercise TTL pruning cleanly via pruneExpired(futureMs)
    corpVault.redactText({ sessionId: 'short-ttl', text: 'Phone: 13800138000', ttlSeconds: 1 });
    corpVault.redactText({ sessionId: 'short-ttl', text: 'Email: second@maskra.dev', ttlSeconds: 1 });
    expect(corpVault.pruneExpired(Date.now() + 5_000)).toBeGreaterThanOrEqual(1);
    expect(() =>
      corpVault.restoreText({ sessionId: 'short-ttl', maskedText: '[PHONE_1]' })
    ).toThrow(/not found or has expired/);

    const restoredPartial = vault.restoreText({
      sessionId: 'sess-2',
      maskedText: '[PHONE_1] and [PERSON_99]',
    });
    expect(restoredPartial.restoredText).toBe('13800138000 and [PERSON_99]');
    expect(restoredPartial.replacedCount).toBe(1);

    const mockPipeline: IMaskraPipeline = {
      init: vi.fn().mockResolvedValue(undefined),
      redact: vi.fn(),
      redactBatch: vi.fn() as unknown as IMaskraPipeline['redactBatch'],
      dispose: vi.fn().mockResolvedValue(undefined),
    };
    const handle: MaskraHttpServerHandle = await startMaskraHttpServer({
      host: '127.0.0.1',
      port: 0,
      pipeline: mockPipeline,
      vault,
    });

    try {
      const badJsonRes = await fetch(`${handle.url}/v1/redact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{malformed',
      });
      expect(badJsonRes.status).toBe(400);

      const nonObjRes = await fetch(`${handle.url}/v1/redact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '[1,2,3]',
      });
      expect(nonObjRes.status).toBe(400);

      const missingImgRes = await fetch(`${handle.url}/v1/redact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(missingImgRes.status).toBe(400);

      const missingTextRes = await fetch(`${handle.url}/v1/vault/redact`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(missingTextRes.status).toBe(400);

      const missingRestoreRes = await fetch(`${handle.url}/v1/vault/restore`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(missingRestoreRes.status).toBe(400);

      const notFoundRes = await fetch(`${handle.url}/v1/nonexistent`);
      expect(notFoundRes.status).toBe(404);
    } finally {
      await handle.close();
    }
  });

  it('exercises MaskraPipeline error handling, renderer fallback, strict gate, and 2D table pairing', async () => {
    const lineAt = (text: string, left: number, top: number): OcrTextLine => ({
      text,
      confidence: 0.99,
      bbox: { left, top, width: 120, height: 24 },
      polygon: [
        { x: left, y: top },
        { x: left + 120, y: top },
        { x: left + 120, y: top + 24 },
        { x: left, y: top + 24 },
      ],
    });

    const failingOcr: IOcrEngine = {
      init: vi.fn().mockResolvedValue(undefined),
      recognize: vi.fn().mockRejectedValue(new Error('onnx boom')),
      dispose: vi.fn().mockResolvedValue(undefined),
    };
    const ocrFailPipeline = new MaskraPipeline({ ocrEngine: failingOcr });
    await expect(ocrFailPipeline.redact(Buffer.from('img'))).rejects.toThrow(/OCR recognition failed/);
    await ocrFailPipeline.dispose();

    const tableOcr: IOcrEngine = {
      init: vi.fn().mockResolvedValue(undefined),
      recognize: vi.fn().mockResolvedValue({
        imageWidth: 800,
        imageHeight: 600,
        processingTimeMs: 5,
        lines: [
          lineAt('保单号：', 20, 40),
          lineAt('PA202600001234', 180, 40),
          lineAt('投保人：', 20, 90),
          lineAt('王五', 180, 90),
          lineAt('中国平安财产保险股份有限公司', 20, 140),
          lineAt('北京市朝阳区建国路88号', 20, 180),
          lineAt('   ', 20, 220),
        ],
      }),
      dispose: vi.fn().mockResolvedValue(undefined),
    };

    const legacyRenderer = {
      render: vi.fn().mockResolvedValue(Buffer.from('legacy-png')),
      dispose: vi.fn(),
    };
    const fallbackPipeline = new MaskraPipeline({
      ocrEngine: tableOcr,
      renderer: legacyRenderer as unknown as ConstructorParameters<typeof MaskraPipeline>[0] extends { renderer?: infer R } ? R : never,
    });
    const out = await fallbackPipeline.redact(Buffer.from('img'), {
      lang: 'en',
      entities: [PiiEntityType.CUSTOM, PiiEntityType.PERSON, PiiEntityType.ADDRESS],
      maskVehicleId: false,
      generateAuditReport: false,
    });
    expect(out.redactedImageBuffer.toString()).toBe('legacy-png');
    expect(out.auditRecord).toBeUndefined();
    expect(legacyRenderer.render).toHaveBeenCalledTimes(1);
    await fallbackPipeline.dispose();

    const strictRenderer = {
      render: vi.fn(),
      renderResult: vi.fn().mockResolvedValue({
        redactedBuffer: Buffer.from('partial'),
        renderedCount: 0,
        invalidCount: 1,
        warnings: ['bad bbox'],
      }),
    };
    const strictPipeline = new MaskraPipeline({
      ocrEngine: tableOcr,
      renderer: strictRenderer as unknown as ConstructorParameters<typeof MaskraPipeline>[0] extends { renderer?: infer R } ? R : never,
    });
    await expect(
      strictPipeline.redact(Buffer.from('img'), {
        strict: true,
        profile: 'insurance_policy',
      })
    ).rejects.toThrow(/Strict safety gate violation/);

    strictRenderer.renderResult.mockRejectedValueOnce(new Error('sharp crash'));
    await expect(strictPipeline.redact(Buffer.from('img'))).rejects.toThrow(/Rendering failed/);

    const customErr = new MaskraError('custom', MaskraErrorCode.ERR_IMAGE_DECODE_FAILED, 'RENDERING');
    strictRenderer.renderResult.mockRejectedValueOnce(customErr);
    await expect(strictPipeline.redact(Buffer.from('img'))).rejects.toBe(customErr);
    await strictPipeline.dispose();
  });
});
