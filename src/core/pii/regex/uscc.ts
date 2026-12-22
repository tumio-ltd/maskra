/**
 * Unified Social Credit Code (USCC) Recognition and Checksum Engine
 * Complies with GB 32100-2015 Standard (18-character with Mod 31-2 Checksum)
 * @module maskra/core/pii/regex/uscc
 */

import { PiiEntityType, type DetectedEntity } from '../../types/pii.js';

/** Base-31 character set for USCC (excluding confusing characters I, O, S, V, Z) */
const USCC_CHARS = '0123456789ABCDEFGHJKLMNPQRTUWXY';

/** Lookup table mapping character to Base-31 integer value */
const USCC_CHAR_MAP = new Map<string, number>();
for (let i = 0; i < USCC_CHARS.length; i++) {
  const ch = USCC_CHARS.charAt(i);
  USCC_CHAR_MAP.set(ch, i);
}

/** GB 32100-2015 Weighting factors W_i = 3^(i-1) mod 31 for i = 1..17 */
const WEIGHTS = [1, 3, 9, 27, 19, 26, 16, 17, 20, 29, 25, 13, 8, 24, 10, 30, 28];

/**
 * Validates whether an 18-character string conforms to the GB 32100-2015 USCC specification
 * including character set compliance and Mod 31-2 checksum.
 * @param code 18-character candidate USCC string
 * @returns true if strictly valid; false otherwise
 */
export function isValidUSCC(code: string): boolean {
  if (code.length !== 18) {
    return false;
  }

  const normalized = code.toUpperCase();

  // Validate all 18 characters belong to the Base-31 set
  for (let i = 0; i < 18; i++) {
    const ch = normalized.charAt(i);
    if (!USCC_CHAR_MAP.has(ch)) {
      return false;
    }
  }

  // Calculate weighted sum for the first 17 characters
  let sum = 0;
  for (let i = 0; i < 17; i++) {
    const ch = normalized.charAt(i);
    const val = USCC_CHAR_MAP.get(ch) ?? 0;
    const weight = WEIGHTS[i] ?? 0;
    sum += val * weight;
  }

  const remainder = sum % 31;
  const checkIndex = (31 - remainder) % 31;
  const expectedCheckChar = USCC_CHARS.charAt(checkIndex);
  const actualCheckChar = normalized.charAt(17);

  return actualCheckChar === expectedCheckChar;
}

/**
 * Regex matching candidate 18-character USCC sequences:
 * 1st digit: Registration dept (1, 2, 3, 4, 5, 6, 7, 8, 9, A, Y)
 * 2nd digit: Org category (1, 2, 3, 9, etc.)
 * 3-8 digits: Administrative district (6 digits)
 * 9-17 digits: Org entity code (9 Base-31 chars)
 * 18th digit: Check character (Base-31 char)
 */
const USCC_REGEX = /(?:^|[^\dA-Z])([123456789AY][1239][0-9]{6}[0-9A-HJ-NPQRTUWXY]{10})(?=[^\dA-Z]|$)/g;

/**
 * Scans an OCR text line and detects validated Unified Social Credit Identifiers (USCC)
 * @param text The input plaintext line
 * @returns Array of DetectedEntity with exact character offsets
 */
export function detectUSCC(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  USCC_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = USCC_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate && isValidUSCC(candidate)) {
      const offsetInMatch = match[0].indexOf(candidate);
      const startIdx = match.index + (offsetInMatch >= 0 ? offsetInMatch : 0);
      const endIdx = startIdx + candidate.length;

      entities.push({
        type: PiiEntityType.USCC,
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
