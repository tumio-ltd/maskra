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
  const m = /^(\d{3})([- ])(\d{2})\2(\d{4})$/.exec(ssn.trim());
  if (!m) {
    return false;
  }

  const area = parseInt(m[1]!, 10);
  const group = parseInt(m[3]!, 10);
  const serial = parseInt(m[4]!, 10);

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

const SSN_REGEX = /(?:^|[^\d-])(\d{3}[- ]\d{2}[- ]\d{4})(?=[^\d-]|$)/g;
const SSN_ANCHORED_COMPACT_REGEX =
  /(?:^|[^A-Za-z])(?:SSN|Social\s+Security(?:\s*(?:No|Number|#))?)\.?\s*[:#]?\s*(\d{9})(?=[^\d]|$)/gi;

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

  SSN_ANCHORED_COMPACT_REGEX.lastIndex = 0;
  let compactMatch: RegExpExecArray | null;
  while ((compactMatch = SSN_ANCHORED_COMPACT_REGEX.exec(text)) !== null) {
    const candidate = compactMatch[1];
    if (
      candidate &&
      isValidSSN(`${candidate.slice(0, 3)}-${candidate.slice(3, 5)}-${candidate.slice(5)}`)
    ) {
      const offset = compactMatch[0].lastIndexOf(candidate);
      const startIdx = compactMatch.index + (offset >= 0 ? offset : 0);
      entities.push({
        type: PiiEntityType.SSN,
        text: candidate,
        startIdx,
        endIdx: startIdx + candidate.length,
        confidence: 0.95,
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
  const trimmed = ein.trim();
  if (!/^\d{2}-\d{7}$/.test(trimmed)) {
    return false;
  }
  return !trimmed.startsWith('00-');
}

const TAX_ID_REGEX = /(?:^|[^\d-])((?!00)\d{2}-\d{7})(?=[^\d-]|$)/g;
const EIN_ANCHORED_COMPACT_REGEX =
  /(?:^|[^A-Za-z])(?:EIN|FEIN|Employer\s+ID(?:entification)?(?:\s*(?:No|Number|#))?)\.?\s*[:#]?\s*((?!00)\d{9})(?=[^\d]|$)/gi;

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

  EIN_ANCHORED_COMPACT_REGEX.lastIndex = 0;
  let compactEin: RegExpExecArray | null;
  while ((compactEin = EIN_ANCHORED_COMPACT_REGEX.exec(text)) !== null) {
    const candidate = compactEin[1];
    if (candidate && !candidate.startsWith('00')) {
      const offset = compactEin[0].lastIndexOf(candidate);
      const startIdx = compactEin.index + (offset >= 0 ? offset : 0);
      entities.push({
        type: PiiEntityType.TAX_ID,
        text: candidate,
        startIdx,
        endIdx: startIdx + candidate.length,
        confidence: 0.93,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  return entities;
}

// ============================================================================
// 5. North American Checksummed Identifiers (US ITIN, CA SIN, US ABA Routing)
// ============================================================================

/**
 * Validates a US Individual Taxpayer Identification Number (ITIN).
 * IRS rules: 9XX-GG-SSSS where GG is 50-65, 70-88, 90-92, or 94-99 and SSSS != 0000.
 */
export function isValidITIN(itin: string): boolean {
  const m = /^(9\d{2})([- ])(\d{2})\2(\d{4})$/.exec(itin.trim());
  if (!m) {
    return false;
  }
  const group = parseInt(m[3]!, 10);
  const serial = parseInt(m[4]!, 10);
  if (serial === 0) {
    return false;
  }
  return (
    (group >= 50 && group <= 65) ||
    (group >= 70 && group <= 88) ||
    (group >= 90 && group <= 92) ||
    (group >= 94 && group <= 99)
  );
}

const ITIN_REGEX = /(?:^|[^\d-])(9\d{2}[- ]\d{2}[- ]\d{4})(?=[^\d-]|$)/g;

/** Detects US ITIN values in text and tags them as PiiEntityType.TAX_ID. */
export function detectITIN(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  ITIN_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = ITIN_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate && isValidITIN(candidate)) {
      const offset = match[0].indexOf(candidate);
      const startIdx = match.index + (offset >= 0 ? offset : 0);
      entities.push({
        type: PiiEntityType.TAX_ID,
        text: candidate,
        startIdx,
        endIdx: startIdx + candidate.length,
        confidence: 0.97,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  return entities;
}

/**
 * Validates a 9-digit Canadian Social Insurance Number (SIN) using Luhn Mod-10.
 * Leading digits 0 and 8 are unassigned and rejected.
 */
export function isValidCanadianSIN(sin: string): boolean {
  const digits = sin.replace(/[- ]/g, '');
  if (!/^[1-79]\d{8}$/.test(digits)) {
    return false;
  }
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    let d = digits.charCodeAt(i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

const CA_SIN_REGEX = /(?:^|[^\d-])(\d{3}([- ])\d{3}\2\d{3})(?=[^\d-]|$)/g;

/** Detects formatted Canadian SIN numbers (XXX-XXX-XXX or XXX XXX XXX) as PiiEntityType.SSN. */
export function detectCanadianSIN(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  CA_SIN_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = CA_SIN_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate && isValidCanadianSIN(candidate)) {
      const offset = match[0].indexOf(candidate);
      const startIdx = match.index + (offset >= 0 ? offset : 0);
      entities.push({
        type: PiiEntityType.SSN,
        text: candidate,
        startIdx,
        endIdx: startIdx + candidate.length,
        confidence: 0.97,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  return entities;
}

/**
 * Validates a 9-digit US ABA Routing Transit Number (3-7-1 weighted Mod-10 + valid Fed prefix).
 */
export function isValidAbaRouting(routing: string): boolean {
  const digits = routing.trim();
  if (!/^\d{9}$/.test(digits)) {
    return false;
  }
  const prefix = parseInt(digits.slice(0, 2), 10);
  const validPrefix =
    prefix <= 12 ||
    (prefix >= 21 && prefix <= 32) ||
    (prefix >= 61 && prefix <= 72) ||
    prefix === 80;
  if (!validPrefix) {
    return false;
  }
  const d = digits.split('').map((c) => c.charCodeAt(0) - 48);
  const sum =
    3 * (d[0]! + d[3]! + d[6]!) +
    7 * (d[1]! + d[4]! + d[7]!) +
    (d[2]! + d[5]! + d[8]!);
  return sum % 10 === 0;
}

const ABA_ROUTING_REGEX =
  /(?:^|[^A-Za-z])(?:ABA|Routing(?:\s*(?:No|Number|#))?|RTN)\.?\s*[:#]?\s*(\d{9})(?=[^\d]|$)/gi;

/** Detects keyword-anchored US ABA Routing numbers as PiiEntityType.CORP_BANK_ACCOUNT. */
export function detectAbaRouting(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  ABA_ROUTING_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = ABA_ROUTING_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate && isValidAbaRouting(candidate)) {
      const offset = match[0].lastIndexOf(candidate);
      const startIdx = match.index + (offset >= 0 ? offset : 0);
      entities.push({
        type: PiiEntityType.CORP_BANK_ACCOUNT,
        text: candidate,
        startIdx,
        endIdx: startIdx + candidate.length,
        confidence: 0.96,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  return entities;
}

// ============================================================================
// 6. UK & EU Structured Identifiers (NINO, FR NIR, DE IdNr, EU VAT, Sort Code)
// ============================================================================

const UK_NINO_DISALLOWED_PREFIXES = new Set(['BG', 'GB', 'NK', 'KN', 'TN', 'NT', 'ZZ']);

/**
 * Validates a UK National Insurance Number (NINO).
 */
export function isValidUkNino(nino: string): boolean {
  const normalized = nino.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z]\d{6}[A-D]$/.test(normalized)) {
    return false;
  }
  return !UK_NINO_DISALLOWED_PREFIXES.has(normalized.slice(0, 2));
}

const UK_NINO_REGEX =
  /(?:^|[^A-Za-z0-9])([A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z] ?\d{2} ?\d{2} ?\d{2} ?[A-D])(?=[^A-Za-z0-9]|$)/g;

/** Detects UK National Insurance Numbers (NINO) as PiiEntityType.SSN. */
export function detectUkNino(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  UK_NINO_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = UK_NINO_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate && isValidUkNino(candidate)) {
      const offset = match[0].indexOf(candidate);
      const startIdx = match.index + (offset >= 0 ? offset : 0);
      entities.push({
        type: PiiEntityType.SSN,
        text: candidate,
        startIdx,
        endIdx: startIdx + candidate.length,
        confidence: 0.97,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  return entities;
}

/**
 * Validates a 15-character French NIR (INSEE social security number) using Mod-97.
 * Supports Corsica department codes 2A (-> 19) and 2B (-> 18).
 */
export function isValidFrenchNir(nir: string): boolean {
  const normalized = nir.replace(/\s+/g, '').toUpperCase();
  if (!/^[12]\d{2}(?:0[1-9]|1[0-2]|[2-9]\d)(?:\d{2}|2[AB])\d{6}\d{2}$/.test(normalized)) {
    return false;
  }
  const body = normalized.slice(0, 13).replace('2A', '19').replace('2B', '18');
  const key = parseInt(normalized.slice(13), 10);
  try {
    return 97 - Number(BigInt(body) % 97n) === key;
  } catch {
    return false;
  }
}

const FR_NIR_REGEX =
  /(?:^|[^\dA-Za-z])([12] ?\d{2} ?(?:0[1-9]|1[0-2]|[2-9]\d) ?(?:\d{2}|2[AB]) ?\d{3} ?\d{3} ?\d{2})(?=[^\dA-Za-z]|$)/gi;

/** Detects French NIR (INSEE) numbers as PiiEntityType.SSN. */
export function detectFrenchNir(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  FR_NIR_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = FR_NIR_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate && isValidFrenchNir(candidate)) {
      const offset = match[0].indexOf(candidate);
      const startIdx = match.index + (offset >= 0 ? offset : 0);
      entities.push({
        type: PiiEntityType.SSN,
        text: candidate,
        startIdx,
        endIdx: startIdx + candidate.length,
        confidence: 0.99,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  return entities;
}

/**
 * Validates an 11-digit German Steuer-ID (IdNr) using ISO/IEC 7064 Mod 11,10
 * and BZSt digit-repetition constraints.
 */
export function isValidGermanIdNr(idnr: string): boolean {
  const digits = idnr.replace(/\s+/g, '');
  if (!/^[1-9]\d{10}$/.test(digits)) {
    return false;
  }
  const counts = new Map<string, number>();
  for (let i = 0; i < 10; i++) {
    const ch = digits[i]!;
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  const repeated = [...counts.values()].filter((c) => c >= 2);
  if (repeated.length !== 1 || (repeated[0] !== 2 && repeated[0] !== 3)) {
    return false;
  }
  let product = 10;
  for (let i = 0; i < 10; i++) {
    let sum = (digits.charCodeAt(i) - 48 + product) % 10;
    if (sum === 0) sum = 10;
    product = (2 * sum) % 11;
  }
  const check = 11 - product;
  return (check === 10 ? 0 : check) === digits.charCodeAt(10) - 48;
}

const DE_IDNR_REGEX = /(?:^|[^\d])([1-9]\d ?\d{3} ?\d{3} ?\d{3})(?=[^\d]|$)/g;

/** Detects German Steuer-ID (IdNr) numbers as PiiEntityType.TAX_ID. */
export function detectGermanIdNr(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  DE_IDNR_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = DE_IDNR_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate && isValidGermanIdNr(candidate)) {
      const offset = match[0].indexOf(candidate);
      const startIdx = match.index + (offset >= 0 ? offset : 0);
      entities.push({
        type: PiiEntityType.TAX_ID,
        text: candidate,
        startIdx,
        endIdx: startIdx + candidate.length,
        confidence: 0.98,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  return entities;
}

const EU_VAT_PATTERNS =
  /^(?:DE\d{9}|FR[A-HJ-NP-Z0-9]{2}\d{9}|GB(?:\d{9}|\d{12})|NL\d{9}B\d{2}|ES[A-Z0-9]\d{7}[A-Z0-9]|IT\d{11}|ATU\d{8}|BE[01]\d{9}|IE\d{7}[A-W]{1,2})$/;

/** Validates structured EU / UK VAT identification numbers across major jurisdictions. */
export function isValidEuVatId(vat: string): boolean {
  const normalized = vat.replace(/\s+/g, '').toUpperCase();
  return EU_VAT_PATTERNS.test(normalized);
}

const EU_VAT_REGEX =
  /(?:^|[^A-Za-z0-9])((?:DE\d{9}|FR[A-HJ-NP-Z0-9]{2}\d{9}|GB(?:\d{9}|\d{12})|NL\d{9}B\d{2}|ES[A-Z0-9]\d{7}[A-Z0-9]|IT\d{11}|ATU\d{8}|BE[01]\d{9}|IE\d{7}[A-W]{1,2}))(?=[^A-Za-z0-9]|$)/g;

/** Detects EU / UK VAT IDs as PiiEntityType.TAX_ID. */
export function detectEuVatId(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  EU_VAT_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = EU_VAT_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate && isValidEuVatId(candidate)) {
      const offset = match[0].indexOf(candidate);
      const startIdx = match.index + (offset >= 0 ? offset : 0);
      entities.push({
        type: PiiEntityType.TAX_ID,
        text: candidate,
        startIdx,
        endIdx: startIdx + candidate.length,
        confidence: 0.94,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  return entities;
}

/** Validates UK bank Sort Code format (XX-XX-XX). */
export function isValidUkSortCode(code: string): boolean {
  return /^\d{2}-\d{2}-\d{2}$/.test(code.trim());
}

const UK_SORT_CODE_REGEX =
  /(?:^|[^A-Za-z])(?:Sort[- ]?Code|S\/C|SC)\.?\s*[:#]?\s*(\d{2}-\d{2}-\d{2})(?=[^\d-]|$)/gi;

/** Detects keyword-anchored UK Bank Sort Codes as PiiEntityType.CORP_BANK_ACCOUNT. */
export function detectUkSortCode(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  UK_SORT_CODE_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = UK_SORT_CODE_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate && isValidUkSortCode(candidate)) {
      const offset = match[0].lastIndexOf(candidate);
      const startIdx = match.index + (offset >= 0 ? offset : 0);
      entities.push({
        type: PiiEntityType.CORP_BANK_ACCOUNT,
        text: candidate,
        startIdx,
        endIdx: startIdx + candidate.length,
        confidence: 0.95,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  return entities;
}

// ============================================================================
// 7. Composite International PII Detector
// ============================================================================

/**
 * Detects all international compliance PII entities in text.
 * @param text The input plaintext line
 * @returns Array of DetectedEntity sorted by startIdx
 */
export function detectInternationalPII(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [
    ...detectSSN(text),
    ...detectITIN(text),
    ...detectCanadianSIN(text),
    ...detectAbaRouting(text),
    ...detectUkNino(text),
    ...detectFrenchNir(text),
    ...detectGermanIdNr(text),
    ...detectEuVatId(text),
    ...detectUkSortCode(text),
    ...detectIBAN(text),
    ...detectPassport(text),
    ...detectTaxId(text),
  ];

  return entities.sort((a, b) => a.startIdx - b.startIdx);
}
