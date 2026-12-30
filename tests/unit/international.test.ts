/**
 * Unit Tests for International PII Rules Engine (WP-105.4 / TC-105, TC-106, TC-107, TC-109)
 */

import { describe, it, expect } from 'vitest';
import {
  isValidSSN,
  detectSSN,
  isValidIBAN,
  detectIBAN,
  calculateMrzCheckDigit,
  isValidPassportMRZ,
  detectPassport,
  isValidEIN,
  detectTaxId,
  isValidITIN,
  detectITIN,
  isValidCanadianSIN,
  detectCanadianSIN,
  isValidAbaRouting,
  detectAbaRouting,
  isValidUkNino,
  detectUkNino,
  isValidFrenchNir,
  detectFrenchNir,
  isValidGermanIdNr,
  detectGermanIdNr,
  isValidEuVatId,
  detectEuVatId,
  isValidUkSortCode,
  detectUkSortCode,
  detectInternationalPII,
} from '../../src/core/pii/regex/international.js';
import { PiiEntityType } from '../../src/core/types/pii.js';

describe('WP-105.4 International Compliance Rules Engine', () => {
  describe('TC-105: US Social Security Number (SSN)', () => {
    it('should validate valid SSA SSN patterns', () => {
      expect(isValidSSN('123-45-6789')).toBe(true);
      expect(isValidSSN('219-09-9999')).toBe(true);
      expect(isValidSSN('899-99-9999')).toBe(true);
      expect(isValidSSN('001-01-0001')).toBe(true);
    });

    it('should reject invalid SSN patterns according to SSA guidelines', () => {
      // Area cannot be 000, 666, or 900-999
      expect(isValidSSN('000-45-6789')).toBe(false);
      expect(isValidSSN('666-45-6789')).toBe(false);
      expect(isValidSSN('900-45-6789')).toBe(false);
      expect(isValidSSN('999-45-6789')).toBe(false);

      // Group cannot be 00
      expect(isValidSSN('123-00-6789')).toBe(false);

      // Serial cannot be 0000
      expect(isValidSSN('123-45-0000')).toBe(false);

      // Invalid format or length
      expect(isValidSSN('123456789')).toBe(false);
      expect(isValidSSN('12-345-6789')).toBe(false);
      expect(isValidSSN('abc-de-fghi')).toBe(false);
    });

    it('should detect SSN in surrounding text and tag with PiiEntityType.SSN', () => {
      const line = 'Claimant Tax Identifier: SSN 219-09-5432, verified under policy US-9081.';
      const entities = detectSSN(line);

      expect(entities).toHaveLength(1);
      const entity = entities[0]!;
      expect(entity.type).toBe(PiiEntityType.SSN);
      expect(entity.text).toBe('219-09-5432');
      expect(line.substring(entity.startIdx, entity.endIdx)).toBe('219-09-5432');
      expect(entity.confidence).toBe(0.99);
      expect(entity.sourceStage).toBe('STAGE_1_REGEX');
    });

    it('should not detect invalid SSN in text (area 000 / 666)', () => {
      const line = 'Invalid SSN references: 000-12-3456 and 666-99-1234 should be ignored.';
      const entities = detectSSN(line);
      expect(entities).toHaveLength(0);
    });

    it('should detect space-separated and anchored compact SSN', () => {
      const line = 'Space SSN 219 09 5432 and SSN: 219095432 should both match.';
      const entities = detectSSN(line);
      expect(entities.map((e) => e.text)).toEqual(['219 09 5432', '219095432']);
    });
  });

  describe('TC-106: International Bank Account Number (IBAN ISO 13616)', () => {
    it('should calculate and validate correct IBANs across multiple countries', () => {
      // UK IBAN
      expect(isValidIBAN('GB82WEST12345698765432')).toBe(true);
      expect(isValidIBAN('GB82 WEST 1234 5698 7654 32')).toBe(true);

      // Germany IBAN
      expect(isValidIBAN('DE89370400440532013000')).toBe(true);
      expect(isValidIBAN('DE89 3704 0044 0532 0130 00')).toBe(true);

      // France IBAN
      expect(isValidIBAN('FR1420041010050500013M02606')).toBe(true);

      // Switzerland IBAN
      expect(isValidIBAN('CH9300762011623852957')).toBe(true);
    });

    it('should reject invalid IBAN with incorrect checksum or bad characters', () => {
      // Wrong check digits (GB83 instead of GB82)
      expect(isValidIBAN('GB83WEST12345698765432')).toBe(false);

      // Corrupted account number
      expect(isValidIBAN('DE89370400440532013001')).toBe(false);

      // Too short (< 15 characters)
      expect(isValidIBAN('GB82WEST1234')).toBe(false);

      // Special characters
      expect(isValidIBAN('GB82WEST12345698765432#')).toBe(false);
    });

    it('should detect formatted and continuous IBANs in text', () => {
      const text =
        'Please wire reimbursement to IBAN: DE89 3704 0044 0532 0130 00 or fallback GB82WEST12345698765432.';
      const entities = detectIBAN(text);

      expect(entities).toHaveLength(2);
      expect(entities[0]!.type).toBe(PiiEntityType.IBAN);
      expect(entities[0]!.text).toBe('DE89 3704 0044 0532 0130 00');
      expect(text.substring(entities[0]!.startIdx, entities[0]!.endIdx)).toBe(
        'DE89 3704 0044 0532 0130 00',
      );

      expect(entities[1]!.type).toBe(PiiEntityType.IBAN);
      expect(entities[1]!.text).toBe('GB82WEST12345698765432');
      expect(text.substring(entities[1]!.startIdx, entities[1]!.endIdx)).toBe(
        'GB82WEST12345698765432',
      );
    });
  });

  describe('TC-107: ICAO Doc 9303 MRZ Passport Checksum & Extraction', () => {
    it('should correctly calculate ICAO 9303 7-3-1 check digit', () => {
      // Official ICAO Doc 9303 Part 3 Example:
      // Document number "L898902C3" with weights 7-3-1 produces check digit 6
      expect(calculateMrzCheckDigit('L898902C3')).toBe(6);
      expect(isValidPassportMRZ('L898902C3', '6')).toBe(true);
      expect(isValidPassportMRZ('L898902C3', 6)).toBe(true);
      expect(isValidPassportMRZ('L898902C3', '5')).toBe(false);

      // Filler '<' maps to 0
      expect(calculateMrzCheckDigit('123<<<<<<')).toBe((1 * 7 + 2 * 3 + 3 * 1) % 10); // 16 % 10 = 6
    });

    it('should detect ICAO 9303 MRZ TD3 Line 2 in text', () => {
      const mrzLine2 = 'L898902C36UTO7408122F1204159ZE184226B<<<<<10';
      const entities = detectPassport(mrzLine2);

      expect(entities.length).toBeGreaterThanOrEqual(1);
      const passportEntity = entities[0]!;
      expect(passportEntity.type).toBe(PiiEntityType.PASSPORT);
      expect(passportEntity.text).toBe('L898902C36');
      expect(passportEntity.confidence).toBe(0.99);
    });

    it('should detect standard Chinese passport numbers (E/G/D/S/P + 8 digits)', () => {
      const text = '持照人护照信息：E12345678（中国普通电子护照），旧护照 G87654321 已注销。';
      const entities = detectPassport(text);

      expect(entities).toHaveLength(2);
      expect(entities[0]!.type).toBe(PiiEntityType.PASSPORT);
      expect(entities[0]!.text).toBe('E12345678');
      expect(entities[1]!.type).toBe(PiiEntityType.PASSPORT);
      expect(entities[1]!.text).toBe('G87654321');
    });

    it('should detect keyword-guided passport number', () => {
      const text = 'Beneficiary Passport No: K90123456 issued by authority.';
      const entities = detectPassport(text);

      expect(entities).toHaveLength(1);
      expect(entities[0]!.type).toBe(PiiEntityType.PASSPORT);
      expect(entities[0]!.text).toBe('K90123456');
    });
  });

  describe('TC-109: US Tax ID / Employer Identification Number (EIN)', () => {
    it('should validate valid EIN patterns', () => {
      expect(isValidEIN('12-3456789')).toBe(true);
      expect(isValidEIN('82-9876543')).toBe(true);
    });

    it('should reject invalid EIN patterns (00 prefix or wrong format)', () => {
      expect(isValidEIN('00-1234567')).toBe(false);
      expect(isValidEIN('123-456789')).toBe(false);
      expect(isValidEIN('12-345678')).toBe(false);
      expect(isValidEIN('123456789')).toBe(false);
    });

    it('should detect EIN in contract header and tag with TAX_ID', () => {
      const text = 'Employer Identification Number (EIN): 12-3456789, registered under IRS Campus 12.';
      const entities = detectTaxId(text);

      expect(entities).toHaveLength(1);
      const entity = entities[0]!;
      expect(entity.type).toBe(PiiEntityType.TAX_ID);
      expect(entity.text).toBe('12-3456789');
      expect(text.substring(entity.startIdx, entity.endIdx)).toBe('12-3456789');
      expect(entity.confidence).toBe(0.95);
    });

    it('should detect anchored compact 9-digit EIN', () => {
      const entities = detectTaxId('Company EIN: 829876543');
      expect(entities).toHaveLength(1);
      expect(entities[0]!.text).toBe('829876543');
      expect(entities[0]!.type).toBe(PiiEntityType.TAX_ID);
    });
  });

  describe('detectInternationalPII composite detection', () => {
    it('should aggregate and sort all detected international PII entities', () => {
      const line =
        'Client SSN: 219-09-5432, IBAN: GB82WEST12345698765432, EIN: 82-9876543, Passport: E99887766.';
      const entities = detectInternationalPII(line);

      expect(entities).toHaveLength(4);
      expect(entities[0]!.type).toBe(PiiEntityType.SSN);
      expect(entities[1]!.type).toBe(PiiEntityType.IBAN);
      expect(entities[2]!.type).toBe(PiiEntityType.TAX_ID);
      expect(entities[3]!.type).toBe(PiiEntityType.PASSPORT);

      // Verify offsets are sorted in ascending order
      for (let i = 1; i < entities.length; i++) {
        expect(entities[i]!.startIdx).toBeGreaterThan(entities[i - 1]!.startIdx);
      }
    });
  });

  describe('North American Checksummed Identifiers (US ITIN, CA SIN, US ABA Routing)', () => {
    it('should validate and detect US ITIN while rejecting invalid IRS groups', () => {
      expect(isValidITIN('911-70-1234')).toBe(true);
      expect(isValidITIN('987-50-0001')).toBe(true);
      expect(isValidITIN('911-99-1234')).toBe(true);
      expect(isValidITIN('911-66-1234')).toBe(false);
      expect(isValidITIN('911-93-1234')).toBe(false);
      expect(isValidITIN('911-70-0000')).toBe(false);
      expect(isValidITIN('811-70-1234')).toBe(false);

      const entities = detectITIN('Non-resident tax ID ITIN: 911-70-1234, invalid 911-66-1234.');
      expect(entities).toHaveLength(1);
      expect(entities[0]!.type).toBe(PiiEntityType.TAX_ID);
      expect(entities[0]!.text).toBe('911-70-1234');
    });

    it('should validate and detect Canadian SIN via Luhn Mod-10', () => {
      expect(isValidCanadianSIN('046-454-286')).toBe(false); // leading 0 disallowed
      expect(isValidCanadianSIN('846-454-286')).toBe(false); // leading 8 disallowed
      expect(isValidCanadianSIN('123-456-782')).toBe(true); // valid Luhn
      expect(isValidCanadianSIN('123 456 782')).toBe(true);
      expect(isValidCanadianSIN('123-456-789')).toBe(false);

      const entities = detectCanadianSIN('SIN: 123-456-782 and bad 123-456-789');
      expect(entities).toHaveLength(1);
      expect(entities[0]!.type).toBe(PiiEntityType.SSN);
      expect(entities[0]!.text).toBe('123-456-782');
    });

    it('should validate and detect anchored US ABA Routing Transit Numbers', () => {
      expect(isValidAbaRouting('021000021')).toBe(true); // JPMorgan Chase NY
      expect(isValidAbaRouting('011000015')).toBe(true); // Federal Reserve Boston
      expect(isValidAbaRouting('021000022')).toBe(false); // bad checksum
      expect(isValidAbaRouting('991000021')).toBe(false); // bad prefix
      expect(isValidAbaRouting('12345')).toBe(false);

      const entities = detectAbaRouting(
        'Wire via ABA Routing: 021000021, ignore unanchored 011000015 and invalid ABA 021000022.'
      );
      expect(entities).toHaveLength(1);
      expect(entities[0]!.type).toBe(PiiEntityType.CORP_BANK_ACCOUNT);
      expect(entities[0]!.text).toBe('021000021');
    });
  });

  describe('UK & EU Structured Identifiers (NINO, FR NIR, DE IdNr, EU VAT, Sort Code)', () => {
    it('should validate and detect UK NINO while rejecting disallowed prefixes', () => {
      expect(isValidUkNino('AB 12 34 56 C')).toBe(true);
      expect(isValidUkNino('AB123456C')).toBe(true);
      expect(isValidUkNino('GB123456C')).toBe(false);
      expect(isValidUkNino('ZZ 12 34 56 A')).toBe(false);
      expect(isValidUkNino('DQ123456C')).toBe(false);

      const entities = detectUkNino('NINO: AB 12 34 56 C, invalid GB 12 34 56 C.');
      expect(entities).toHaveLength(1);
      expect(entities[0]!.type).toBe(PiiEntityType.SSN);
      expect(entities[0]!.text).toBe('AB 12 34 56 C');
    });

    it('should validate and detect French NIR (including Corsica 2A) via Mod-97', () => {
      expect(isValidFrenchNir('1 85 05 78 006 084 91')).toBe(true);
      expect(isValidFrenchNir('285052A00608482')).toBe(true);
      expect(isValidFrenchNir('185057800608492')).toBe(false);

      const entities = detectFrenchNir('NIR: 1 85 05 78 006 084 91 and 285052A00608482');
      expect(entities).toHaveLength(2);
      expect(entities[0]!.type).toBe(PiiEntityType.SSN);
      expect(entities[1]!.text).toBe('285052A00608482');
    });

    it('should validate and detect German Steuer-ID (IdNr) via ISO 7064 Mod 11,10', () => {
      expect(isValidGermanIdNr('86095742719')).toBe(true);
      expect(isValidGermanIdNr('86 095 742 719')).toBe(true);
      expect(isValidGermanIdNr('86095742710')).toBe(false);
      expect(isValidGermanIdNr('12345678903')).toBe(false); // all unique digits
      expect(isValidGermanIdNr('06095742719')).toBe(false); // leading zero

      const entities = detectGermanIdNr('Steuer-ID: 86 095 742 719, bad 86095742710.');
      expect(entities).toHaveLength(1);
      expect(entities[0]!.type).toBe(PiiEntityType.TAX_ID);
      expect(entities[0]!.text).toBe('86 095 742 719');
    });

    it('should validate and detect EU / UK VAT IDs and anchored UK Sort Codes', () => {
      expect(isValidEuVatId('DE123456789')).toBe(true);
      expect(isValidEuVatId('GB999999973')).toBe(true);
      expect(isValidEuVatId('NL123456789B01')).toBe(true);
      expect(isValidEuVatId('XX123456789')).toBe(false);

      const vats = detectEuVatId('VAT DE123456789 and NL123456789B01.');
      expect(vats.map((v) => v.text)).toEqual(['DE123456789', 'NL123456789B01']);
      expect(vats[0]!.type).toBe(PiiEntityType.TAX_ID);

      expect(isValidUkSortCode('12-34-56')).toBe(true);
      expect(isValidUkSortCode('123456')).toBe(false);
      const sortCodes = detectUkSortCode('Sort Code: 12-34-56, ignore bare 98-76-54.');
      expect(sortCodes).toHaveLength(1);
      expect(sortCodes[0]!.type).toBe(PiiEntityType.CORP_BANK_ACCOUNT);
      expect(sortCodes[0]!.text).toBe('12-34-56');
    });
  });
});
