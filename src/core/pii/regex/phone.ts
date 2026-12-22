/**
 * Mainland China Mobile Phone Number Recognition Engine
 * Complies with MIIT Allocation Rules (13x, 14x, 15x, 16x, 17x, 18x, 19x)
 * @module maskra/core/pii/regex/phone
 */

import { PiiEntityType, type DetectedEntity } from '../../types/pii.js';

/**
 * Regex for Mainland China 11-digit mobile phone numbers:
 * - Optional +86, 0086, or 86 country prefix
 * - Optional separator (space, hyphen) after prefix and within digits (3-4-4 grouping)
 * - Strict word boundaries / lookaround to avoid partial extraction from longer numeric sequences
 */
const PHONE_REGEX = /(?:^|[^\d+])(?:\+?86[- ]?|0086[- ]?)?(1[3-9]\d)(?:[- ]?(\d{4})[- ]?|(\d{4}))(\d{4})(?=[^\d]|$)/g;

/**
 * Normalizes and validates whether an 11-digit string is a plausible Chinese mobile number.
 * @param digits 11-digit normalized string
 * @returns boolean
 */
export function isValidChineseMobile(digits: string): boolean {
  if (digits.length !== 11) {
    return false;
  }
  return /^1[3-9]\d{9}$/.test(digits);
}

/**
 * Scans an OCR text line and detects validated Mainland China mobile phone numbers
 * @param text The input plaintext line
 * @returns Array of DetectedEntity with exact character offsets
 */
export function detectChineseMobile(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  PHONE_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = PHONE_REGEX.exec(text)) !== null) {
    const fullMatch = match[0];
    const prefix1 = match[1] ?? '';
    const mid1 = match[2] ?? match[3] ?? '';
    const suffix1 = match[4] ?? '';
    const rawNumber = `${prefix1}${mid1}${suffix1}`;

    if (isValidChineseMobile(rawNumber)) {
      // Calculate exact start index inside the original line by locating the first digit '1' or '+'
      const leadingCharOffset = fullMatch.search(/\+?86|1[3-9]/);
      const startIdx = match.index + (leadingCharOffset >= 0 ? leadingCharOffset : 0);
      
      // Calculate end index by finding the end of the matched phone number
      const matchedContent = fullMatch.slice(leadingCharOffset >= 0 ? leadingCharOffset : 0);
      const trailingNonDigitMatch = matchedContent.match(/[\d]/g);
      if (trailingNonDigitMatch && trailingNonDigitMatch.length >= 11) {
        // Last digit position
        let lastDigitPos = -1;
        for (let i = matchedContent.length - 1; i >= 0; i--) {
          const ch = matchedContent.charCodeAt(i);
          if (ch >= 48 && ch <= 57) {
            lastDigitPos = i;
            break;
          }
        }
        const endIdx = startIdx + lastDigitPos + 1;
        const matchedText = text.slice(startIdx, endIdx);

        entities.push({
          type: PiiEntityType.PHONE,
          text: matchedText,
          startIdx,
          endIdx,
          confidence: 0.98,
          sourceStage: 'STAGE_1_REGEX',
        });
      }
    }
  }

  return entities;
}

/** Alias for detectChineseMobile */
export const detectPhone = detectChineseMobile;
