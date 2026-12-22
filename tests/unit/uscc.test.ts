/**
 * Unit Tests for Unified Social Credit Code (USCC) Detector (GB 32100-2015)
 * Tests TC-108 and TC-110 compliance
 */

import { describe, it, expect } from 'vitest';
import { isValidUSCC, detectUSCC } from '../../src/core/pii/regex/uscc.js';
import { PiiEntityType } from '../../src/core/types/pii.js';

describe('Unified Social Credit Code (USCC GB 32100-2015, TC-108)', () => {
  const validUSCC1 = '91110108592366553B';
  const validUSCC2 = '91310000775785552L';

  it('TC-108: should validate legally compliant 18-character USCC codes', () => {
    expect(isValidUSCC(validUSCC1)).toBe(true);
    expect(isValidUSCC(validUSCC2)).toBe(true);
    // Lowercase input should be normalized and validated
    expect(isValidUSCC(validUSCC1.toLowerCase())).toBe(true);
  });

  it('TC-108: should reject USCC with invalid Mod 31-2 checksum', () => {
    // Valid check char is 'B', replace with 'A'
    const invalidCheck = '91110108592366553A';
    expect(isValidUSCC(invalidCheck)).toBe(false);

    // Valid check char is 'L', replace with '0'
    const invalidCheck2 = '913100007757855520';
    expect(isValidUSCC(invalidCheck2)).toBe(false);
  });

  it('should reject USCC containing forbidden characters (I, O, S, V, Z)', () => {
    // Contains 'I'
    expect(isValidUSCC('91110108I92366553B')).toBe(false);
    // Contains 'O'
    expect(isValidUSCC('91110108O92366553B')).toBe(false);
    // Contains 'S'
    expect(isValidUSCC('91110108S92366553B')).toBe(false);
    // Contains 'V'
    expect(isValidUSCC('91110108V92366553B')).toBe(false);
    // Contains 'Z'
    expect(isValidUSCC('91110108Z92366553B')).toBe(false);
  });

  it('should reject strings with length not equal to 18', () => {
    expect(isValidUSCC('91110108592366553')).toBe(false); // 17 chars
    expect(isValidUSCC('91110108592366553B0')).toBe(false); // 19 chars
  });

  it('TC-108: should detect USCC entity in business text with exact offsets', () => {
    const text = `承保机构统一社会信用代码：${validUSCC1}，经办人：王五`;
    const entities = detectUSCC(text);

    expect(entities.length).toBe(1);
    expect(entities[0].type).toBe(PiiEntityType.USCC);
    expect(entities[0].text).toBe(validUSCC1);
    expect(entities[0].startIdx).toBe(text.indexOf(validUSCC1));
    expect(entities[0].endIdx).toBe(text.indexOf(validUSCC1) + 18);
    expect(entities[0].confidence).toBe(0.99);
    expect(entities[0].sourceStage).toBe('STAGE_1_REGEX');
  });

  it('TC-110: should NOT detect invalid USCC candidate in text', () => {
    const text = '企业注册参考序列：91110108592366553A，请勿登记';
    const entities = detectUSCC(text);
    expect(entities.length).toBe(0);
  });
});
