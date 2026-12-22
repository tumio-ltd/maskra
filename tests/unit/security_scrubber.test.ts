/**
 * Unit & Integration Acceptance Tests for Zero-Plaintext Security Scrubber (WP-114 / TC-406, TC-407, TC-503)
 * @module tests/unit/security_scrubber.test
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import sharp from 'sharp';
import {
  scrubError,
  scrubText,
  isSecureLogEnabled,
  secureLog,
} from '../../src/core/security/scrubber.js';
import { MaskraPipeline } from '../../src/core/pipeline/maskra-pipeline.js';
import { MaskraError, MaskraErrorCode } from '../../src/core/types/error.js';
import type { IOcrEngine, OcrResult } from '../../src/core/types/ocr.js';

describe('WP-114 Zero-Plaintext Memory Timing & Secure Logging (TC-406, TC-407, TC-503)', () => {
  const originalEnv = process.env.MASKRA_SECURE_LOG;

  beforeEach(() => {
    delete process.env.MASKRA_SECURE_LOG;
  });

  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env.MASKRA_SECURE_LOG = originalEnv;
    } else {
      delete process.env.MASKRA_SECURE_LOG;
    }
  });

  describe('WP-114.2 & TC-407: scrubText and scrubError Sanitization', () => {
    it('should scrub 18-digit Chinese ID cards and 11-digit mobile numbers with matching length asterisks', () => {
      const input = '用户身份证号为 11010519491231002X，预留手机号码为 13912345678。';
      const scrubbed = scrubText(input);

      expect(scrubbed).not.toContain('11010519491231002X');
      expect(scrubbed).not.toContain('13912345678');
      expect(scrubbed).toContain('******************');
      expect(scrubbed).toContain('***********');
    });

    it('should scrub 16~19 digit bank card numbers and email addresses', () => {
      const input = '扣款银行卡号 6222021234567890123，电子保单已发送至 client.vip@example.com。';
      const scrubbed = scrubText(input);

      expect(scrubbed).not.toContain('6222021234567890123');
      expect(scrubbed).not.toContain('client.vip@example.com');
      expect(scrubbed).toContain('*******************');
      expect(scrubbed).toContain('***@***.***');
    });

    it('should scrub anchored Chinese person names', () => {
      const input = '投保人：张伟；被保险人：李明博；受益人：法定。';
      const scrubbed = scrubText(input);

      expect(scrubbed).not.toContain('张伟');
      expect(scrubbed).not.toContain('李明博');
      expect(scrubbed).toContain('投保人：**');
      expect(scrubbed).toContain('被保险人：***');
    });

    it('should format MaskraError into a clean structured string without raw stack leaks', () => {
      const err = new MaskraError(
        'Validation failed for card 6222021234567890',
        MaskraErrorCode.ERR_MODEL_INIT_FAILED,
        'INIT',
        { card: '6222021234567890' }
      );
      const scrubbed = scrubError(err);

      expect(scrubbed).toBe(
        '[ERR_MODEL_INIT_FAILED] Validation failed for card **************** (stage: INIT)'
      );
      expect(scrubbed).not.toContain('6222021234567890');
    });
  });

  describe('WP-114.3: MASKRA_SECURE_LOG=1 Environment Variable Linkage', () => {
    it('should detect when MASKRA_SECURE_LOG is enabled or disabled', () => {
      expect(isSecureLogEnabled()).toBe(false);

      process.env.MASKRA_SECURE_LOG = '1';
      expect(isSecureLogEnabled()).toBe(true);

      process.env.MASKRA_SECURE_LOG = '0';
      expect(isSecureLogEnabled()).toBe(false);
    });

    it('should block raw stack trace propagation when MASKRA_SECURE_LOG=1', () => {
      process.env.MASKRA_SECURE_LOG = '1';

      const uncontrolledError = new Error('Database connection failed while querying user 11010519491231002X');
      const scrubbed = scrubError(uncontrolledError);

      expect(scrubbed).toMatch(/^\[ERROR\]/);
      expect(scrubbed).not.toContain('11010519491231002X');
      expect(scrubbed).toContain('******************');
      // Stack trace frames should not be leaked in secure log mode
      expect(scrubbed).not.toContain('at describe');
      expect(scrubbed).not.toContain('at it');
    });

    it('should scrub console outputs in secureLog wrapper', () => {
      process.env.MASKRA_SECURE_LOG = '1';
      const consoleSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      secureLog('Processing applicant 13800138000', new Error('Failed for 11010519491231002X'));

      expect(consoleSpy).toHaveBeenCalledTimes(1);
      const loggedCall = consoleSpy.mock.calls[0]!;
      const fullLogStr = loggedCall.map(String).join(' ');

      expect(fullLogStr).not.toContain('13800138000');
      expect(fullLogStr).not.toContain('11010519491231002X');
      expect(fullLogStr).toContain('***********');
      expect(fullLogStr).toContain('******************');

      consoleSpy.mockRestore();
    });
  });

  describe('WP-114.1 & TC-406, TC-503: Zero-Plaintext Memory Timing & Audit Compliance', () => {
    it('TC-406 & TC-503: should immediately deconstruct plaintext on entities and produce clean SHA256 audit record', async () => {
      const mockOcrEngine: IOcrEngine = {
        init: vi.fn().mockResolvedValue(undefined),
        dispose: vi.fn().mockResolvedValue(undefined),
        recognize: vi.fn(),
      };

      const testImage = await sharp({
        create: {
          width: 600,
          height: 300,
          channels: 3,
          background: { r: 255, g: 255, b: 255 },
        },
      })
        .png()
        .toBuffer();

      const sensitiveId = '11010519491231002X';
      const sensitivePhone = '13800138000';
      const sensitivePerson = '张伟';
      const sensitiveOrg = '北京极光星云科技有限公司';

      const mockOcrResult: OcrResult = {
        lines: [
          {
            text: `投保人：${sensitivePerson}，身份证号：${sensitiveId}，手机：${sensitivePhone}`,
            confidence: 0.99,
            bbox: { left: 20, top: 20, width: 500, height: 30 },
            polygon: [
              { x: 20, y: 20 },
              { x: 520, y: 20 },
              { x: 520, y: 50 },
              { x: 20, y: 50 },
            ],
          },
          {
            text: `投保单位：${sensitiveOrg}`,
            confidence: 0.98,
            bbox: { left: 20, top: 70, width: 400, height: 30 },
            polygon: [
              { x: 20, y: 70 },
              { x: 420, y: 70 },
              { x: 420, y: 100 },
              { x: 20, y: 100 },
            ],
          },
        ],
        imageWidth: 600,
        imageHeight: 300,
        timings: {
          preprocessMs: 2,
          detInferenceMs: 10,
          postprocessMs: 2,
          recInferenceMs: 15,
          totalOcrMs: 29,
        },
      };

      (mockOcrEngine.recognize as ReturnType<typeof vi.fn>).mockResolvedValue(mockOcrResult);

      const pipeline = new MaskraPipeline({ ocrEngine: mockOcrEngine });
      await pipeline.init();

      const output = await pipeline.redact(testImage, {
        strategy: 'black_box',
        generateAuditReport: true,
      });

      // 1. Verify that output audit record exists
      expect(output.auditRecord).toBeDefined();
      const audit = output.auditRecord!;

      // 2. Serialize full audit record to JSON string (simulating .maskra_audit.json export)
      const auditJsonString = JSON.stringify(audit, null, 2);

      // 3. TC-503 Verification: Zero sensitive plaintext in exported audit JSON
      expect(auditJsonString).not.toContain(sensitiveId);
      expect(auditJsonString).not.toContain(sensitivePhone);
      expect(auditJsonString).not.toContain(sensitivePerson);
      expect(auditJsonString).not.toContain(sensitiveOrg);

      // 4. TC-406 Verification: Each entity has valid 64-char SHA256 and textLength > 0, but NO plaintext
      expect(audit.entities.length).toBeGreaterThanOrEqual(4);
      for (const ent of audit.entities) {
        expect((ent as unknown as { text?: string }).text).toBeUndefined();
        expect(ent.textSha256).toMatch(/^[a-f0-9]{64}$/);
        expect(ent.textLength).toBeGreaterThan(0);
        expect(ent.box).toBeDefined();
        expect(ent.box.width).toBeGreaterThan(0);
        expect(ent.box.height).toBeGreaterThan(0);
      }
    });
  });
});
