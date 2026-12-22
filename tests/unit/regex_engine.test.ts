/**
 * Comprehensive Acceptance & Stress Suite for High-Precision Regex Engine
 * Validates TC-101 ~ TC-110 and Anti-Perturbation False Alarm Resistance (<= 0.1%)
 * @module tests/unit/regex_engine.test
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { RegexPiiEngine } from '../../src/core/pii/regex/engine.js';
import { isValidLuhn } from '../../src/core/pii/regex/bank-card.js';
import { PiiEntityType } from '../../src/core/types/pii.js';
import type { OcrTextLine } from '../../src/core/types/ocr.js';

describe('WP-105 Unified High-Precision Regex Engine (TC-101 ~ TC-110)', () => {
  let engine: RegexPiiEngine;

  beforeEach(() => {
    engine = new RegexPiiEngine();
  });

  // TC-101: Chinese Citizen ID Card with 'X' check digit
  it('TC-101: should accurately match valid 18-digit Chinese ID card with X check digit', () => {
    const text = '投保人身份证件号：11010519491231002X，经公安部系统比对一致。';
    const entities = engine.detectText(text);

    expect(entities).toHaveLength(1);
    const entity = entities[0]!;
    expect(entity.type).toBe(PiiEntityType.ID_CARD);
    expect(entity.text).toBe('11010519491231002X');
    expect(text.substring(entity.startIdx, entity.endIdx)).toBe('11010519491231002X');
    expect(entity.confidence).toBe(0.99);
  });

  // TC-102: Chinese Citizen ID Card with invalid ISO 7064 MOD 11-2 check digit
  it('TC-102: should reject fake ID card with invalid ISO 7064 MOD 11-2 checksum', () => {
    // 110105194912310029: last digit 9 is wrong (should be X)
    const text = '虚假证件号测试：110105194912310029 以及 310115199508151239 均为校验失败样本。';
    const entities = engine.detectText(text);

    expect(entities).toHaveLength(0);
  });

  // TC-103: Mainland China 11-digit mobile phone numbers with or without +86
  it('TC-103: should match Mainland China 11-digit mobile phone (+86 and standard)', () => {
    const text = '紧急联系人移动电话：+86 13800138000，备用联系方式：18612345678。';
    const entities = engine.detectText(text);

    expect(entities).toHaveLength(2);
    expect(entities[0]!.type).toBe(PiiEntityType.PHONE);
    expect(entities[0]!.text).toBe('+86 13800138000');
    expect(text.substring(entities[0]!.startIdx, entities[0]!.endIdx)).toBe('+86 13800138000');

    expect(entities[1]!.type).toBe(PiiEntityType.PHONE);
    expect(entities[1]!.text).toBe('18612345678');
    expect(text.substring(entities[1]!.startIdx, entities[1]!.endIdx)).toBe('18612345678');
  });

  // TC-104: International credit card / debit card with Luhn Mod-10 checksum
  it('TC-104: should detect Luhn-valid credit card and debit card numbers', () => {
    const text = '保费自动划扣账户：Visa信用卡 4532 0151 1283 0366 或 银联借记卡 6222021234567890128。';
    const entities = engine.detectText(text);

    expect(entities).toHaveLength(2);
    expect(entities[0]!.type).toBe(PiiEntityType.CREDIT_CARD);
    expect(entities[0]!.text).toBe('4532 0151 1283 0366');

    expect(entities[1]!.type).toBe(PiiEntityType.CREDIT_CARD);
    expect(entities[1]!.text).toBe('6222021234567890128');
  });

  // TC-105: US Social Security Number (SSN)
  it('TC-105: should accurately identify and tag US SSN with PiiEntityType.SSN', () => {
    const text = 'US Insured SSN: 219-09-5432 under group policy.';
    const entities = engine.detectText(text);

    expect(entities).toHaveLength(1);
    expect(entities[0]!.type).toBe(PiiEntityType.SSN);
    expect(entities[0]!.text).toBe('219-09-5432');
  });

  // TC-106: International Bank Account Number (IBAN ISO 13616)
  it('TC-106: should validate and tag IBAN with ISO 13616 checksum', () => {
    const text = 'Cross-border payout via IBAN: DE89 3704 0044 0532 0130 00.';
    const entities = engine.detectText(text);

    expect(entities).toHaveLength(1);
    expect(entities[0]!.type).toBe(PiiEntityType.IBAN);
    expect(entities[0]!.text).toBe('DE89 3704 0044 0532 0130 00');
  });

  // TC-107: International Passport with ICAO 9303 MRZ Checksum
  it('TC-107: should accurately extract and tag passport from MRZ TD3 Line 2', () => {
    const text = 'MRZ TD3 Line 2: L898902C36UTO7408122F1204159ZE184226B<<<<<10';
    const entities = engine.detectText(text);

    expect(entities.length).toBeGreaterThanOrEqual(1);
    const passport = entities.find((e) => e.type === PiiEntityType.PASSPORT);
    expect(passport).toBeDefined();
    expect(passport!.text).toBe('L898902C36');
  });

  // TC-108: Unified Social Credit Code (USCC GB 32100-2015)
  it('TC-108: should validate 18-character USCC with ISO Mod 31-2 checksum', () => {
    const text = '签约企业社会信用代码：91110108592366553B，请办理企业投保核保。';
    const entities = engine.detectText(text);

    expect(entities).toHaveLength(1);
    expect(entities[0]!.type).toBe(PiiEntityType.USCC);
    expect(entities[0]!.text).toBe('91110108592366553B');
  });

  // TC-109: International Tax ID / Employer Identification Number (EIN)
  it('TC-109: should detect standard US EIN tax identification numbers', () => {
    const text = 'Corporate Tax Reference EIN: 12-3456789.';
    const entities = engine.detectText(text);

    expect(entities).toHaveLength(1);
    expect(entities[0]!.type).toBe(PiiEntityType.TAX_ID);
    expect(entities[0]!.text).toBe('12-3456789');
  });

  // TC-110: Anti-Perturbation False Alarm Resistance (<= 0.1% false alarm rate)
  it('TC-110: should resist false alarms on 1,000 non-PII policy numbers, serials, and timestamps', () => {
    let falseAlarms = 0;
    const TOTAL_SAMPLES = 1000;

    // 1. Test 400 16-digit policy serial numbers and contract numbers that fail Luhn
    for (let i = 0; i < 400; i++) {
      let raw = `2026${String(i).padStart(4, '0')}99887760`;
      if (isValidLuhn(raw)) {
        raw = `2026${String(i).padStart(4, '0')}99887761`;
      }
      const res = engine.detectText(`保单合同流水号：${raw}`);
      const falseMatch = res.filter(
        (e) => e.type === PiiEntityType.CREDIT_CARD || e.type === PiiEntityType.ID_CARD
      );
      falseAlarms += falseMatch.length;
    }

    // 2. Test 400 18-digit timestamps / order sequence numbers
    for (let i = 0; i < 400; i++) {
      const ts = `202610051200${String(i).padStart(6, '0')}`;
      const res = engine.detectText(`数据批次追踪码：${ts}`);
      const falseMatch = res.filter(
        (e) => e.type === PiiEntityType.ID_CARD || e.type === PiiEntityType.USCC
      );
      falseAlarms += falseMatch.length;
    }

    // 3. Test 200 normal text paragraphs with common numbers (dates, amounts, percentages)
    const normalTexts = [
      '本保单生效日期为 2026年10月05日，总保费人民币 15,800.00 元整。',
      '免赔额为 500 元，赔付比例为 80%，最高保额不超过 1000000 元。',
      '发票流水号：NO.2026-INV-998812，开票日期：2026-09-30。',
      '合同条款第 12.3 条：若违约需支付日万分之五的违约金，总计不得超过合同总额的 20%。',
      '技术指标说明：内存背压阈值 512MB，并发数 4，吞吐量 >= 25 张/秒。',
    ];

    for (let i = 0; i < 200; i++) {
      const line = normalTexts[i % normalTexts.length]!;
      const res = engine.detectText(line);
      falseAlarms += res.length;
    }

    const falseAlarmRate = falseAlarms / TOTAL_SAMPLES;
    // Acceptance criteria: false alarm rate <= 0.1% (<= 1 in 1000)
    expect(falseAlarmRate).toBeLessThanOrEqual(0.001);
  });

  // Whitelist Exclusion Acceptance Test
  it('should completely exempt entities matching the loaded domain whitelist', async () => {
    const text = '签约企业社会信用代码：91110108592366553B，客服咨询专线：13800138000。';

    // Before whitelist: both detected
    const before = engine.detectText(text);
    expect(before).toHaveLength(2);

    // Load whitelist containing the corporate USCC
    await engine.loadWhitelist(['91110108592366553B']);

    // After whitelist: only the phone number remains
    const after = engine.detectText(text);
    expect(after).toHaveLength(1);
    expect(after[0]!.type).toBe(PiiEntityType.PHONE);
    expect(after[0]!.text).toBe('13800138000');
  });

  // Multi-line Batch Detection Interface Test (IPiiDetector)
  it('should support batch processing over multiple OcrTextLine objects', async () => {
    const lines: OcrTextLine[] = [
      {
        text: '投保人：张伟 身份证：11010519491231002X',
        bbox: { left: 10, top: 20, width: 300, height: 30 },
        polygon: [
          { x: 10, y: 20 },
          { x: 310, y: 20 },
          { x: 310, y: 50 },
          { x: 10, y: 50 },
        ],
        confidence: 0.98,
      },
      {
        text: '联系电话：13800138000 保费扣款卡号：4532 0151 1283 0366',
        bbox: { left: 10, top: 60, width: 400, height: 30 },
        polygon: [
          { x: 10, y: 60 },
          { x: 410, y: 60 },
          { x: 410, y: 90 },
          { x: 10, y: 90 },
        ],
        confidence: 0.97,
      },
      {
        text: '业务单号：202610051200000001 (非敏感业务流水)',
        bbox: { left: 10, top: 100, width: 250, height: 30 },
        polygon: [
          { x: 10, y: 100 },
          { x: 260, y: 100 },
          { x: 260, y: 130 },
          { x: 10, y: 130 },
        ],
        confidence: 0.99,
      },
    ];

    const batchResults = await engine.detectBatch(lines);

    expect(batchResults.size).toBe(3);
    const line0Results = batchResults.get(lines[0]!);
    expect(line0Results).toHaveLength(1);
    expect(line0Results![0]!.type).toBe(PiiEntityType.ID_CARD);

    const line1Results = batchResults.get(lines[1]!);
    expect(line1Results).toHaveLength(2);
    expect(line1Results![0]!.type).toBe(PiiEntityType.PHONE);
    expect(line1Results![1]!.type).toBe(PiiEntityType.CREDIT_CARD);

    const line2Results = batchResults.get(lines[2]!);
    expect(line2Results).toHaveLength(0);
  });
});
