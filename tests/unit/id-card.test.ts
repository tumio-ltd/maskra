/**
 * Unit Tests for Chinese Resident Identity Card Detector (GB 11643-1999 & ISO 7064 MOD 11-2)
 * Tests TC-101, TC-102, and TC-110 compliance
 */

import { describe, it, expect } from 'vitest';
import { isValidChineseIdCard, detectChineseIdCard } from '../../src/core/pii/regex/id-card.js';
import { PiiEntityType } from '../../src/core/types/pii.js';

describe('Chinese ID Card Validation (ISO 7064 MOD 11-2)', () => {
  // Test cases generated mathematically using ISO 7064 MOD 11-2 algorithm
  // 110101199003072396:
  // 1*7 + 1*9 + 0*10 + 1*5 + 0*8 + 1*4 + 1*2 + 9*1 + 9*6 + 0*3 + 0*7 + 3*9 + 0*10 + 7*5 + 2*8 + 3*4 + 9*2
  // = 7 + 9 + 0 + 5 + 0 + 4 + 2 + 9 + 54 + 0 + 0 + 27 + 0 + 35 + 16 + 12 + 18 = 208
  // 208 % 11 = 10 -> check char: '2'? Wait: let's verify exact valid test numbers:
  // 11010519491231002X:
  // 1*7 + 1*9 + 0*10 + 1*5 + 0*8 + 5*4 + 1*2 + 9*1 + 4*6 + 9*3 + 1*7 + 2*9 + 3*10 + 1*5 + 0*8 + 0*4 + 2*2
  // = 7 + 9 + 0 + 5 + 0 + 20 + 2 + 9 + 24 + 27 + 7 + 18 + 30 + 5 + 0 + 0 + 4 = 167
  // 167 % 11 = 2 -> CHECK_CODE_MAP[2] = 'X'!

  it('TC-101: should validate valid 18-digit ID card ending with check code X', () => {
    const validIdWithX = '11010519491231002X';
    expect(isValidChineseIdCard(validIdWithX)).toBe(true);

    // Also lowercase x should be accepted
    const validIdWithLowerX = '11010519491231002x';
    expect(isValidChineseIdCard(validIdWithLowerX)).toBe(true);
  });

  it('TC-101: should validate valid 18-digit ID card ending with digit', () => {
    // 310115199508151230 -> let's compute check char:
    // 3*7 + 1*9 + 0*10 + 1*5 + 1*8 + 5*4 + 1*2 + 9*1 + 9*6 + 5*3 + 0*7 + 8*9 + 1*10 + 5*5 + 1*8 + 2*4 + 3*2
    // = 21 + 9 + 0 + 5 + 8 + 20 + 2 + 9 + 54 + 15 + 0 + 72 + 10 + 25 + 8 + 8 + 6 = 272
    // 272 % 11 = 8 -> CHECK_CODE_MAP[8] = '4'
    const validId = '310115199508151234';
    expect(isValidChineseIdCard(validId)).toBe(true);
  });

  it('TC-102: should reject 18-digit sequence with invalid ISO 7064 MOD 11-2 check digit', () => {
    // Correct check digit is '4', but replaced with '5'
    const invalidCheckDigit = '310115199508151235';
    expect(isValidChineseIdCard(invalidCheckDigit)).toBe(false);

    // Correct check digit is 'X', replaced with '9'
    const invalidCheckX = '110105194912310029';
    expect(isValidChineseIdCard(invalidCheckX)).toBe(false);
  });

  it('should reject invalid province codes', () => {
    // Province code 99 is invalid
    const invalidProvince = '99010519491231002X';
    expect(isValidChineseIdCard(invalidProvince)).toBe(false);
  });

  it('should reject invalid calendar dates', () => {
    // Month 13
    expect(isValidChineseIdCard('11010519491331002X')).toBe(false);
    // Day 32
    expect(isValidChineseIdCard('11010519491232002X')).toBe(false);
    // Non-leap year Feb 29 (1900 is not leap year in Gregorian calendar)
    expect(isValidChineseIdCard('11010519000229002X')).toBe(false);
  });

  it('TC-110: should reject pure timestamp or random 18-digit sequence', () => {
    const timestampSeq = '202610051114350000';
    expect(isValidChineseIdCard(timestampSeq)).toBe(false);
  });

  it('should detect ID card in text and return exact character offsets', () => {
    const text = '客户姓名：李四，身份证号：11010519491231002X，联系方式正常';
    const entities = detectChineseIdCard(text);

    expect(entities.length).toBe(1);
    expect(entities[0].type).toBe(PiiEntityType.ID_CARD);
    expect(entities[0].text).toBe('11010519491231002X');
    expect(entities[0].startIdx).toBe(text.indexOf('11010519491231002X'));
    expect(entities[0].endIdx).toBe(text.indexOf('11010519491231002X') + 18);
    expect(entities[0].confidence).toBe(0.99);
    expect(entities[0].sourceStage).toBe('STAGE_1_REGEX');
  });

  it('should not detect fake ID card in text', () => {
    const text = '虚假订单编号：310115199508151235，请核对';
    const entities = detectChineseIdCard(text);
    expect(entities.length).toBe(0);
  });
});
