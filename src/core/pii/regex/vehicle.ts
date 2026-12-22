/**
 * Vehicle Identifying Information (Quasi-PII) Regular Expression Detectors
 * Detects Chinese vehicle license plates, 17-digit VIN (chassis numbers), and engine numbers.
 * @module maskra/core/pii/regex/vehicle
 */

import { PiiEntityType, type DetectedEntity } from '../../types/pii.js';

/** Standard Chinese provinces and municipal abbreviations */
const PROVINCE_PREFIXES = '京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领';

/**
 * Standard Chinese license plate regex (Blue, Yellow, Green New Energy, Special):
 * e.g. 渝A-CX873, 渝ACX873, 京A88888, 粤B12345D, 沪AD12345
 */
const LICENSE_PLATE_REGEX = new RegExp(
  `(?:[${PROVINCE_PREFIXES}][A-HJ-NP-Z][\\s-·•]?(?:[A-HJ-NP-Z0-9]{4}[A-HJ-NP-Z0-9挂学警港澳练]|[DF][A-HJ-NP-Z0-9]\\d{4}|\\d{5}[DF]))(?=[^\\u4e00-\\u9fa5A-Za-z0-9]|$)`,
  'g'
);

/** Anchor-assisted license plate regex */
const ANCHORED_PLATE_REGEX = new RegExp(
  `(?:号牌号码|车牌号码|车牌号|号牌|车船牌号|车牌)[\\s:：-]*([${PROVINCE_PREFIXES}][A-HJ-NP-Z][\\s-·•]?[A-HJ-NP-Z0-9]{4,6}[A-HJ-NP-Z0-9挂学警港澳练]?)`,
  'g'
);

/**
 * 17-digit ISO 3779 Vehicle Identification Number (VIN) regex (excludes I, O, Q)
 */
const VIN_REGEX = /\b([A-HJ-NPR-Z0-9]{17})\b/g;

/** Anchor-assisted VIN regex */
const ANCHORED_VIN_REGEX =
  /(?:车架号(?:码)?|车辆识别代号|车辆识别码|VIN(?:码)?|车架号\/车辆识别代号)[\s:：-]*([A-HJ-NPR-Z0-9]{17})/gi;

/** Anchor-assisted engine number regex */
const ANCHORED_ENGINE_REGEX =
  /(?:发动机号(?:码)?|发动机号码\/电动机号)[\s:：-]*([A-Za-z0-9\-_]{6,16})/g;

/**
 * Detects Chinese license plate numbers in plaintext
 * @param text The input plaintext line
 * @returns Array of DetectedEntity with PLATE_NUMBER type
 */
export function detectPlateNumber(text: string): DetectedEntity[] {
  if (!text || text.length === 0) {
    return [];
  }

  const entities: DetectedEntity[] = [];
  const occupiedRanges: Array<[number, number]> = [];

  const isOccupied = (start: number, end: number): boolean =>
    occupiedRanges.some(([s, e]) => Math.max(s, start) < Math.min(e, end));

  // 1. Anchored detection first (highest confidence)
  ANCHORED_PLATE_REGEX.lastIndex = 0;
  let anchorMatch: RegExpExecArray | null;
  while ((anchorMatch = ANCHORED_PLATE_REGEX.exec(text)) !== null) {
    const fullMatch = anchorMatch[0];
    const plateStr = anchorMatch[1]?.trim();
    if (plateStr) {
      const offset = fullMatch.lastIndexOf(plateStr);
      const startIdx = anchorMatch.index + offset;
      const endIdx = startIdx + plateStr.length;
      if (!isOccupied(startIdx, endIdx)) {
        entities.push({
          type: PiiEntityType.CUSTOM,
          text: plateStr,
          startIdx,
          endIdx,
          confidence: 0.99,
          sourceStage: 'STAGE_1_REGEX',
        });
        occupiedRanges.push([startIdx, endIdx]);
      }
    }
  }

  // 2. Unanchored pattern matching
  LICENSE_PLATE_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LICENSE_PLATE_REGEX.exec(text)) !== null) {
    const startIdx = match.index;
    const endIdx = startIdx + match[0].length;
    if (!isOccupied(startIdx, endIdx)) {
      entities.push({
        type: PiiEntityType.CUSTOM,
        text: match[0],
        startIdx,
        endIdx,
        confidence: 0.97,
        sourceStage: 'STAGE_1_REGEX',
      });
      occupiedRanges.push([startIdx, endIdx]);
    }
  }

  return entities;
}

/**
 * Detects 17-digit Vehicle Identification Numbers (VIN) in plaintext
 * @param text The input plaintext line
 * @returns Array of DetectedEntity with VIN type
 */
export function detectVIN(text: string): DetectedEntity[] {
  if (!text || text.length === 0) {
    return [];
  }

  const entities: DetectedEntity[] = [];
  const occupiedRanges: Array<[number, number]> = [];

  const isOccupied = (start: number, end: number): boolean =>
    occupiedRanges.some(([s, e]) => Math.max(s, start) < Math.min(e, end));

  // 1. Anchored VIN detection (highest confidence)
  ANCHORED_VIN_REGEX.lastIndex = 0;
  let anchorMatch: RegExpExecArray | null;
  while ((anchorMatch = ANCHORED_VIN_REGEX.exec(text)) !== null) {
    const fullMatch = anchorMatch[0];
    const vinStr = anchorMatch[1]?.trim();
    if (vinStr) {
      const offset = fullMatch.lastIndexOf(vinStr);
      const startIdx = anchorMatch.index + offset;
      const endIdx = startIdx + vinStr.length;
      if (!isOccupied(startIdx, endIdx)) {
        entities.push({
          type: PiiEntityType.CUSTOM,
          text: vinStr,
          startIdx,
          endIdx,
          confidence: 0.99,
          sourceStage: 'STAGE_1_REGEX',
        });
        occupiedRanges.push([startIdx, endIdx]);
      }
    }
  }

  // 2. Unanchored 17-digit VIN matching
  VIN_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = VIN_REGEX.exec(text)) !== null) {
    const vinCandidate = match[1];
    if (vinCandidate) {
      const startIdx = match.index;
      const endIdx = startIdx + vinCandidate.length;
      // Exclude pure numeric sequences (likely bank card or serial numbers)
      const hasLetter = /[A-HJ-NPR-Z]/.test(vinCandidate);
      const hasDigit = /\d/.test(vinCandidate);
      if (hasLetter && hasDigit && !isOccupied(startIdx, endIdx)) {
        entities.push({
          type: PiiEntityType.CUSTOM,
          text: vinCandidate,
          startIdx,
          endIdx,
          confidence: 0.95,
          sourceStage: 'STAGE_1_REGEX',
        });
        occupiedRanges.push([startIdx, endIdx]);
      }
    }
  }

  return entities;
}

/**
 * Detects vehicle engine numbers anchored in policy text
 * @param text The input plaintext line
 * @returns Array of DetectedEntity with CUSTOM classification
 */
export function detectEngineNumber(text: string): DetectedEntity[] {
  if (!text || text.length === 0) {
    return [];
  }

  const entities: DetectedEntity[] = [];
  ANCHORED_ENGINE_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ANCHORED_ENGINE_REGEX.exec(text)) !== null) {
    const fullMatch = match[0];
    const engineStr = match[1]?.trim();
    if (engineStr) {
      const offset = fullMatch.lastIndexOf(engineStr);
      const startIdx = match.index + offset;
      const endIdx = startIdx + engineStr.length;
      entities.push({
        type: PiiEntityType.CUSTOM,
        text: engineStr,
        startIdx,
        endIdx,
        confidence: 0.96,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  return entities;
}
