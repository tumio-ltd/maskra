/**
 * Unit Tests for Mainland China Mobile Phone and Bank Card Detectors
 * Tests TC-103, TC-104, and TC-110 compliance
 */

import { describe, it, expect } from 'vitest';
import {
  isValidChineseMobile,
  detectChineseMobile,
  isValidNanpPhone,
  detectNanpPhone,
  isValidE164Phone,
  detectE164Phone,
  detectPhone,
} from '../../src/core/pii/regex/phone.js';
import { isValidLuhn, detectBankCard } from '../../src/core/pii/regex/bank-card.js';
import { scrubText } from '../../src/core/security/scrubber.js';
import { SemanticVaultManager } from '../../src/core/vault/semantic-vault.js';
import { PiiEntityType } from '../../src/core/types/pii.js';

describe('Mainland China Mobile Phone Detector (TC-103)', () => {
  it('should validate valid 11-digit mobile numbers', () => {
    expect(isValidChineseMobile('13812345678')).toBe(true);
    expect(isValidChineseMobile('18612345678')).toBe(true);
    expect(isValidChineseMobile('19912345678')).toBe(true);
    expect(isValidChineseMobile('15000000000')).toBe(true);
  });

  it('should reject invalid mobile numbers', () => {
    // Starts with 10 or 12
    expect(isValidChineseMobile('10012345678')).toBe(false);
    expect(isValidChineseMobile('12312345678')).toBe(false);
    // Not 11 digits
    expect(isValidChineseMobile('1381234567')).toBe(false);
    expect(isValidChineseMobile('138123456789')).toBe(false);
  });

  it('TC-103: should detect mobile phone with various formats and prefixes in text', () => {
    const text = '投保人手机：13812345678，备用联系方式：+86 186-1234-5678，座机勿扰';
    const entities = detectChineseMobile(text);

    expect(entities.length).toBe(2);
    expect(entities[0].type).toBe(PiiEntityType.PHONE);
    expect(entities[0].text).toBe('13812345678');
    expect(entities[0].startIdx).toBe(text.indexOf('13812345678'));

    expect(entities[1].type).toBe(PiiEntityType.PHONE);
    expect(entities[1].text).toBe('+86 186-1234-5678');
    expect(entities[1].startIdx).toBe(text.indexOf('+86 186-1234-5678'));
  });

  it('should not detect partial phone number from 18-digit sequence', () => {
    const text = '身份证号码：11010519491231002X，非电话号码';
    const entities = detectChineseMobile(text);
    expect(entities.length).toBe(0);
  });

  it('should validate and detect NANP, E.164, UK local, and anchored EU phone numbers', () => {
    expect(isValidNanpPhone('+1-415-555-0199')).toBe(true);
    expect(isValidNanpPhone('(212) 555-0148 ext. 42')).toBe(true);
    expect(isValidNanpPhone('1-800-555-0199')).toBe(true);
    expect(isValidNanpPhone('123-456-7890')).toBe(false);
    expect(isValidNanpPhone('911-555-0199')).toBe(false);
    expect(isValidNanpPhone('415-511-0199')).toBe(false);
    expect(isValidNanpPhone('415-555')).toBe(false);

    expect(isValidE164Phone('+44 7700 900123')).toBe(true);
    expect(isValidE164Phone('44 7700 900123')).toBe(false);
    expect(isValidE164Phone('+12345')).toBe(false);

    const sample =
      'US: +1 (415) 555-0199 ext. 42, Dot: 212.555.0148, Toll: 1-800-555-0199, UK: +44 7700 900123, UKLoc: 07700 900124, Tel: 030 12345678, FR: 06 12 34 56 78, Fax: 06 12 34 56 78, CN: +86 138-0013-8000';
    const detected = detectPhone(sample);
    const texts = detected.map((e) => e.text);
    expect(texts).toContain('+1 (415) 555-0199 ext. 42');
    expect(texts).toContain('212.555.0148');
    expect(texts).toContain('1-800-555-0199');
    expect(texts).toContain('+44 7700 900123');
    expect(texts).toContain('07700 900124');
    expect(texts).toContain('030 12345678');
    expect(texts).toContain('06 12 34 56 78');
    expect(texts).toContain('+86 138-0013-8000');
    for (const ent of detected) {
      expect(ent.type).toBe(PiiEntityType.PHONE);
      expect(sample.slice(ent.startIdx, ent.endIdx)).toBe(ent.text);
    }

    // False positive guards: dates, bare 10-digit IDs, SSN, EIN, invalid +1 N11, short anchored digits
    expect(detectPhone('Date 2026-12-30, Order 9876543210, SSN 219-09-5432, EIN 12-3456789')).toHaveLength(0);
    expect(detectE164Phone('Emergency +1-911-555-0199')).toHaveLength(0);
    expect(detectNanpPhone('Code 123-456-7890')).toHaveLength(0);
    expect(detectPhone('Tel: 12-34-56')).toHaveLength(0);
    expect(detectPhone('')).toHaveLength(0);

    // Log scrubber masks NANP and E.164 numbers
    const scrubbed = scrubText('Dial +1-415-555-0199 or +44 7700 900123 ext 7');
    expect(scrubbed).not.toContain('415-555-0199');
    expect(scrubbed).not.toContain('7700 900123');

    // SemanticVault roundtrip with international phone
    const vault = new SemanticVaultManager();
    const res = vault.redactText({ text: 'Call me at +1 (415) 555-0199 or +44 7700 900123.' });
    expect(res.maskedText).not.toContain('555-0199');
    expect(res.maskedText).not.toContain('900123');
    const restored = vault.restoreText({
      sessionId: res.sessionId,
      maskedText: res.maskedText,
    });
    expect(restored.restoredText).toBe('Call me at +1 (415) 555-0199 or +44 7700 900123.');
  });
});

describe('Bank Card Luhn Mod-10 Checksum Detector (TC-104, TC-110)', () => {
  // Luhn valid test cards:
  // 4532 0151 1284 3216 (Visa standard test card)
  // 6222 0212 3456 7890:
  // 6*2=3, 2, 2*2=4, 2, 0*2=0, 2, 1*2=2, 2, 3*2=6, 4, 5*2=1, 6, 7*2=5, 8, 9*2=9, 0
  // Sum = 3+2+4+2+0+2+2+2+6+4+1+6+5+8+9+0 = 56 (not 10). Let's construct valid cards!
  // Visa test card: 49927398716 -> 4*1, 9*2=9, 9*1, 2*2=4, 7*1, 3*2=6, 9*1, 8*2=7, 7*1, 1*2=2, 6*1 -> Sum = 4+9+9+4+7+6+9+7+7+2+6 = 70 % 10 = 0! (11 digits, but let's test 16 digits)
  // Standard 16-digit test cards:
  // "4532015112843216":
  // 4*2=8, 5, 3*2=6, 2, 0*2=0, 1, 5*2=1, 1, 1*2=2, 2, 8*2=7, 4, 3*2=6, 2, 1*2=2, 6
  // Sum = 8+5+6+2+0+1+1+1+2+2+7+4+6+2+2+6 = 55 (not luhn).
  // Real test card: 4532 0151 1283 0366:
  // 4*2=8, 5, 3*2=6, 2, 0*2=0, 1, 5*2=1, 1, 1*2=2, 2, 8*2=7, 3, 0*2=0, 3, 6*2=3, 6
  // Sum = 8+5+6+2+0+1+1+1+2+2+7+3+0+3+3+6 = 50 % 10 = 0!

  const validCard1 = '4532015112830366';
  const validCardFormatted = '4532-0151-1283-0366';
  const validUnionPay19 = '6222021234567890128';

  it('TC-104: should validate card conforming to Luhn Mod-10', () => {
    expect(isValidLuhn(validCard1)).toBe(true);
    expect(isValidLuhn(validUnionPay19)).toBe(true);
  });

  it('TC-110: should reject 16-digit order or contract number failing Luhn algorithm', () => {
    // 16-digit sequence with invalid Luhn
    const invalidOrderNumber = '2026100511143501';
    expect(isValidLuhn(invalidOrderNumber)).toBe(false);

    // Another arbitrary 16 digits
    const policyContractNumber = '9876543210123456';
    expect(isValidLuhn(policyContractNumber)).toBe(false);
  });

  it('should reject all-zero and all-same digit sequences', () => {
    expect(isValidLuhn('0000000000000000')).toBe(false);
    expect(isValidLuhn('1111111111111111')).toBe(false);
  });

  it('TC-104: should detect formatted bank card in text with exact offsets', () => {
    const text = `代扣保费银行账户：${validCardFormatted}，户名：张三`;
    const entities = detectBankCard(text);

    expect(entities.length).toBe(1);
    expect(entities[0].type).toBe(PiiEntityType.CREDIT_CARD);
    expect(entities[0].text).toBe(validCardFormatted);
    expect(entities[0].startIdx).toBe(text.indexOf(validCardFormatted));
    expect(entities[0].endIdx).toBe(text.indexOf(validCardFormatted) + validCardFormatted.length);
    expect(entities[0].confidence).toBe(0.99);
    expect(entities[0].sourceStage).toBe('STAGE_1_REGEX');
  });

  it('TC-110: should NOT detect 16-digit contract sequence that fails Luhn', () => {
    const text = '保单查询流水号：9876543210123456，请勿泄露';
    const entities = detectBankCard(text);
    expect(entities.length).toBe(0);
  });

  it('should detect separated Amex 15-digit 4-6-5 card numbers and scrub sensitive western PII in logs', () => {
    const amex = '3782-822463-10005';
    const text = `Corporate Amex card: ${amex} (charged USD 99.00)`;
    const entities = detectBankCard(text);
    expect(entities).toHaveLength(1);
    expect(entities[0]!.text).toBe(amex);
    expect(entities[0]!.type).toBe(PiiEntityType.CREDIT_CARD);

    const scrubbed = scrubText(
      'Card 3782-822463-10005, IBAN DE89 3704 0044 0532 0130 00, BadIBAN DE83 3704 0044 0532 0130 00, SSN 219 09 5432, EIN 12-3456789, Passport No: K90123456'
    );
    expect(scrubbed).not.toContain('3782-822463-10005');
    expect(scrubbed).not.toContain('DE89 3704');
    expect(scrubbed).toContain('DE83 3704 0044 0532 0130 00');
    expect(scrubbed).not.toContain('219 09 5432');
    expect(scrubbed).not.toContain('12-3456789');
    expect(scrubbed).not.toContain('K90123456');
  });
});
