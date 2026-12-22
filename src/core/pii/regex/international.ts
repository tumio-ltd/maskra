/**
 * International Compliance PII Recognition and Checksum Engine
 * Includes US SSN, ICAO 9303 MRZ Passport, ISO 13616 IBAN, and US Tax ID / EIN
 * @module maskra/core/pii/regex/international
 */

import { PiiEntityType, type DetectedEntity } from '../../types/pii.js';

// ============================================================================
// 1. US Social Security Number (SSN)
// ============================================================================

/**
 * Validates whether a candidate string is a compliant US Social Security Number.
 * Format: AAA-GG-SSSS (9 digits with 2 hyphens)
 * Constraints per Social Security Administration (SSA):
 * - Area number (AAA): 001-899 excluding 666 (never 000, 666, or 900-999)
 * - Group number (GG): 01-99 (never 00)
 * - Serial number (SSSS): 0001-9999 (never 0000)
 * @param ssn Candidate SSN string
 * @returns true if passing SSA structure constraints
 */
export function isValidSSN(ssn: string): boolean {
  if (!/^\d{3}-\d{2}-\d{4}$/.test(ssn)) {
    return false;
  }

  const parts = ssn.split('-');
  const areaStr = parts[0] ?? '';
  const groupStr = parts[1] ?? '';
  const serialStr = parts[2] ?? '';

  const area = parseInt(areaStr, 10);
  const group = parseInt(groupStr, 10);
  const serial = parseInt(serialStr, 10);

  // Area number checks
  if (area === 0 || area === 666 || area >= 900) {
    return false;
  }

  // Group number checks
  if (group === 0) {
    return false;
  }

  // Serial number checks
  if (serial === 0) {
    return false;
  }

  return true;
}

const SSN_REGEX = /(?:^|[^\d-])(\d{3}-\d{2}-\d{4})(?=[^\d-]|$)/g;

/**
 * Detects US Social Security Numbers in text
 * @param text The input plaintext line
 * @returns Array of DetectedEntity with SSN classification
 */
export function detectSSN(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  SSN_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = SSN_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate && isValidSSN(candidate)) {
      const offsetInMatch = match[0].indexOf(candidate);
      const startIdx = match.index + (offsetInMatch >= 0 ? offsetInMatch : 0);
      const endIdx = startIdx + candidate.length;

      entities.push({
        type: PiiEntityType.SSN,
        text: candidate,
        startIdx,
        endIdx,
        confidence: 0.99,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  return entities;
}

// ============================================================================
// 2. International Bank Account Number (IBAN - ISO 13616)
// ============================================================================

/**
 * Validates an International Bank Account Number (IBAN) using the ISO 7064 Mod 97-10 algorithm.
 * @param iban Candidate IBAN string (with or without whitespace)
 * @returns true if strictly valid according to ISO 13616
 */
export function isValidIBAN(iban: string): boolean {
  const normalized = iban.replace(/\s+/g, '').toUpperCase();

  // Standard length is between 15 and 34 characters: 2 country + 2 check + 11..30 BBAN
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(normalized)) {
    return false;
  }

  // Move the first 4 characters (country code + check digits) to the end
  const rearranged = normalized.slice(4) + normalized.slice(0, 4);

  // Convert alphabetic characters to integers (A=10, ..., Z=35)
  let numericRepresentation = '';
  for (let i = 0; i < rearranged.length; i++) {
    const code = rearranged.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      // 'A' is 65 -> 65 - 55 = 10
      numericRepresentation += (code - 55).toString();
    } else {
      numericRepresentation += rearranged.charAt(i);
    }
  }

  // ISO 7064 Mod 97-10 remainder must equal 1
  try {
    return BigInt(numericRepresentation) % 97n === 1n;
  } catch {
    return false;
  }
}

/**
 * Regex matching candidate IBAN strings:
 * Format: 2 letters, 2 digits, followed by groups of 4 alphanumeric characters (or continuous)
 */
const IBAN_REGEX =
  /(?:^|[^A-Z0-9])([A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?)(?=[^A-Z0-9]|$)/gi;

/**
 * Detects International Bank Account Numbers (IBAN) in text
 * @param text The input plaintext line
 * @returns Array of DetectedEntity with IBAN classification
 */
export function detectIBAN(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  IBAN_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = IBAN_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate && isValidIBAN(candidate)) {
      const offsetInMatch = match[0].indexOf(candidate);
      const startIdx = match.index + (offsetInMatch >= 0 ? offsetInMatch : 0);
      const endIdx = startIdx + candidate.length;

      entities.push({
        type: PiiEntityType.IBAN,
        text: candidate,
        startIdx,
        endIdx,
        confidence: 0.99,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  return entities;
}

// ============================================================================
// 3. International Passport (ICAO Doc 9303 MRZ Checksum)
// ============================================================================

/** Repeating 7-3-1 weighting factors defined in ICAO Doc 9303 */
const MRZ_WEIGHTS = [7, 3, 1] as const;

/**
 * Calculates the ICAO 9303 check digit for a string of alphanumeric/filler characters.
 * Values: '0'-'9' -> 0-9, 'A'-'Z' -> 10-35, '<' -> 0.
 * Check digit is sum % 10.
 * @param data String of characters to calculate check digit for
 * @returns Single check digit (0-9)
 */
export function calculateMrzCheckDigit(data: string): number {
  let sum = 0;
  for (let i = 0; i < data.length; i++) {
    const ch = data.charAt(i).toUpperCase();
    let val = 0;
    if (ch >= '0' && ch <= '9') {
      val = ch.charCodeAt(0) - 48;
    } else if (ch >= 'A' && ch <= 'Z') {
      val = ch.charCodeAt(0) - 55;
    } else if (ch === '<') {
      val = 0;
    }
    const weight = MRZ_WEIGHTS[i % 3] ?? 1;
    sum += val * weight;
  }
  return sum % 10;
}

/**
 * Validates whether a passport number and its check digit comply with ICAO 9303.
 * @param passportNo 9-character document number
 * @param checkDigit Expected 1-digit check digit
 * @returns true if check digit matches
 */
export function isValidPassportMRZ(passportNo: string, checkDigit: string | number): boolean {
  if (passportNo.length === 0) {
    return false;
  }
  const expected = calculateMrzCheckDigit(passportNo);
  const actual = typeof checkDigit === 'number' ? checkDigit : parseInt(checkDigit, 10);
  return expected === actual;
}

/**
 * ICAO Doc 9303 TD3 Line 2 regex (44 characters):
 * Document number (9 chars) + check digit (1 digit) + nationality (3 chars) + DOB (6) + check (1) + sex (1) + expiry (6) + check (1) ...
 */
const MRZ_LINE2_REGEX =
  /(?:^|[^A-Z0-9<])([A-Z0-9<]{9})([0-9])([A-Z<]{3})([0-9]{6})([0-9])([MF<])([0-9]{6})([0-9])(?:[A-Z0-9<]{14,16})(?=[^A-Z0-9<]|$)/g;

/** Standalone Chinese Passport number pattern: E, G, D, S, P followed by 8 digits */
const CHINESE_PASSPORT_REGEX = /(?:^|[^A-Za-z0-9])([EGDSP][0-9]{8})(?=[^A-Za-z0-9]|$)/g;

/** Passport keyword context followed by passport number */
const PASSPORT_KEYWORD_REGEX =
  /(?:护照(?:号码|号)?|Passport(?:\s*(?:No|Number|#))?)[\s:：]+([A-Z0-9]{7,10})(?=[^\w]|$)/gi;

/**
 * Detects passport numbers in text, prioritizing ICAO 9303 MRZ verification and standard national formats.
 * @param text The input plaintext line
 * @returns Array of DetectedEntity with PASSPORT classification
 */
export function detectPassport(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  const coveredRanges: Array<{ start: number; end: number }> = [];

  const isCovered = (start: number, end: number): boolean =>
    coveredRanges.some((r) => start < r.end && end > r.start);

  // 1. Match ICAO 9303 MRZ TD3 Line 2
  MRZ_LINE2_REGEX.lastIndex = 0;
  let mrzMatch: RegExpExecArray | null;
  while ((mrzMatch = MRZ_LINE2_REGEX.exec(text)) !== null) {
    const docNo = mrzMatch[1];
    const checkDigit = mrzMatch[2];
    if (docNo && checkDigit && isValidPassportMRZ(docNo, checkDigit)) {
      const fullDoc = `${docNo}${checkDigit}`;
      const offset = mrzMatch[0].indexOf(docNo);
      const startIdx = mrzMatch.index + (offset >= 0 ? offset : 0);
      const endIdx = startIdx + fullDoc.length;

      coveredRanges.push({ start: startIdx, end: endIdx });
      entities.push({
        type: PiiEntityType.PASSPORT,
        text: fullDoc,
        startIdx,
        endIdx,
        confidence: 0.99,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  // 2. Match Chinese Passport (E/G/D/S/P + 8 digits)
  CHINESE_PASSPORT_REGEX.lastIndex = 0;
  let chMatch: RegExpExecArray | null;
  while ((chMatch = CHINESE_PASSPORT_REGEX.exec(text)) !== null) {
    const candidate = chMatch[1];
    if (candidate) {
      const offset = chMatch[0].indexOf(candidate);
      const startIdx = chMatch.index + (offset >= 0 ? offset : 0);
      const endIdx = startIdx + candidate.length;

      if (!isCovered(startIdx, endIdx)) {
        coveredRanges.push({ start: startIdx, end: endIdx });
        entities.push({
          type: PiiEntityType.PASSPORT,
          text: candidate,
          startIdx,
          endIdx,
          confidence: 0.95,
          sourceStage: 'STAGE_1_REGEX',
        });
      }
    }
  }

  // 3. Match Keyword-guided Passport numbers
  PASSPORT_KEYWORD_REGEX.lastIndex = 0;
  let kwMatch: RegExpExecArray | null;
  while ((kwMatch = PASSPORT_KEYWORD_REGEX.exec(text)) !== null) {
    const candidate = kwMatch[1];
    if (candidate) {
      const offset = kwMatch[0].lastIndexOf(candidate);
      const startIdx = kwMatch.index + (offset >= 0 ? offset : 0);
      const endIdx = startIdx + candidate.length;

      if (!isCovered(startIdx, endIdx)) {
        coveredRanges.push({ start: startIdx, end: endIdx });
        entities.push({
          type: PiiEntityType.PASSPORT,
          text: candidate,
          startIdx,
          endIdx,
          confidence: 0.92,
          sourceStage: 'STAGE_1_REGEX',
        });
      }
    }
  }

  return entities;
}

// ============================================================================
// 4. Tax Identification Number / US Employer Identification Number (EIN)
// ============================================================================

/**
 * Validates whether a candidate string is a compliant US Employer Identification Number (EIN).
 * Format: XX-XXXXXXX (2 digits, hyphen, 7 digits)
 * Constraints:
 * - Prefix XX must not be '00'
 * @param ein Candidate EIN string
 * @returns true if valid EIN format
 */
export function isValidEIN(ein: string): boolean {
  if (!/^\d{2}-\d{7}$/.test(ein)) {
    return false;
  }
  return !ein.startsWith('00-');
}

const TAX_ID_REGEX = /(?:^|[^\d-])((?!00)\d{2}-\d{7})(?=[^\d-]|$)/g;

/**
 * Detects US Tax ID / Employer Identification Numbers (EIN) in text
 * @param text The input plaintext line
 * @returns Array of DetectedEntity with TAX_ID classification
 */
export function detectTaxId(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  TAX_ID_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TAX_ID_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate && isValidEIN(candidate)) {
      const offsetInMatch = match[0].indexOf(candidate);
      const startIdx = match.index + (offsetInMatch >= 0 ? offsetInMatch : 0);
      const endIdx = startIdx + candidate.length;

      entities.push({
        type: PiiEntityType.TAX_ID,
        text: candidate,
        startIdx,
        endIdx,
        confidence: 0.95,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  return entities;
}

// ============================================================================
// 5. Composite International PII Detector
// ============================================================================

/**
 * Detects all international compliance PII entities (SSN, IBAN, Passport, Tax ID/EIN) in text.
 * @param text The input plaintext line
 * @returns Array of DetectedEntity sorted by startIdx
 */
export function detectInternationalPII(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [
    ...detectSSN(text),
    ...detectIBAN(text),
    ...detectPassport(text),
    ...detectTaxId(text),
  ];

  return entities.sort((a, b) => a.startIdx - b.startIdx);
}
