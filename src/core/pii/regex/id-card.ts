/**
 * Chinese Resident Identity Card (18-digit GB 11643-1999) Recognition and Checksum Engine
 * Implements ISO 7064:1983 MOD 11-2 Checksum Validation
 * @module maskra/core/pii/regex/id-card
 */

import { PiiEntityType, type DetectedEntity } from '../../types/pii.js';

/** Valid provincial prefix codes for Mainland China, HK, Macao, Taiwan */
const VALID_PROVINCE_CODES = new Set([
  '11', '12', '13', '14', '15', // North China
  '21', '22', '23',             // Northeast
  '31', '32', '33', '34', '35', '36', '37', // East China
  '41', '42', '43', '44', '45', '46',       // Central South
  '50', '51', '52', '53', '54',             // Southwest
  '61', '62', '63', '64', '65',             // Northwest
  '71', '81', '82', '91',                   // Taiwan, HK, Macao, Foreigner Permanent Residence
]);

/** ISO 7064 MOD 11-2 Weighting factors W_i = 2^(18-i) mod 11 for i = 1..17 */
const WEIGHTS = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];

/** ISO 7064 MOD 11-2 Checksum characters mapping remainder 0..10 */
const CHECK_CODE_MAP = ['1', '0', 'X', '9', '8', '7', '6', '5', '4', '3', '2'];

/**
 * Validates birth date extracted from ID card (YYYYMMDD)
 * @param yStr Year string (4 digits)
 * @param mStr Month string (2 digits)
 * @param dStr Day string (2 digits)
 * @returns boolean indicating if the date is calendar-valid
 */
function isValidDate(yStr: string, mStr: string, dStr: string): boolean {
  const year = parseInt(yStr, 10);
  const month = parseInt(mStr, 10);
  const day = parseInt(dStr, 10);

  const currentYear = new Date().getFullYear();
  if (year < 1880 || year > currentYear) {
    return false;
  }
  if (month < 1 || month > 12) {
    return false;
  }

  // Days in month validation (accounting for leap years)
  const isLeapYear = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, isLeapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const maxDays = daysInMonth[month - 1];
  if (maxDays === undefined) {
    return false;
  }

  return day >= 1 && day <= maxDays;
}

/**
 * Validates whether an 18-digit string is a legally compliant Chinese ID Card number
 * with valid province code, calendar-valid birth date, and exact ISO 7064 MOD 11-2 checksum.
 * @param id 18-character candidate string
 * @returns true if strictly valid; false otherwise
 */
export function isValidChineseIdCard(id: string): boolean {
  if (id.length !== 18) {
    return false;
  }

  const province = id.slice(0, 2);
  if (!VALID_PROVINCE_CODES.has(province)) {
    return false;
  }

  const yStr = id.slice(6, 10);
  const mStr = id.slice(10, 12);
  const dStr = id.slice(12, 14);
  if (!isValidDate(yStr, mStr, dStr)) {
    return false;
  }

  // Verify first 17 characters are pure digits
  for (let i = 0; i < 17; i++) {
    const code = id.charCodeAt(i);
    if (code < 48 || code > 57) {
      return false;
    }
  }

  // ISO 7064 MOD 11-2 Checksum calculation
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    const digit = parseInt(id.charAt(i), 10);
    const weight = WEIGHTS[i] ?? 0;
    sum += digit * weight;
  }
  const remainder = sum % 11;
  const expectedCheckChar = CHECK_CODE_MAP[remainder];
  const actualCheckChar = id.charAt(17).toUpperCase();

  return actualCheckChar === expectedCheckChar;
}

/** Regex to match 18-character sequences with Chinese ID card structure */
const ID_CARD_REGEX = /\b([1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])\b/g;

/**
 * Scans an OCR text line and detects validated Chinese Identity Card numbers
 * @param text The input plaintext line
 * @returns Array of DetectedEntity with exact character offsets
 */
export function detectChineseIdCard(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  ID_CARD_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = ID_CARD_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate && isValidChineseIdCard(candidate)) {
      entities.push({
        type: PiiEntityType.ID_CARD,
        text: candidate,
        startIdx: match.index,
        endIdx: match.index + candidate.length,
        confidence: 0.99,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  return entities;
}

/** Alias for detectChineseIdCard */
export const detectIdCard = detectChineseIdCard;
