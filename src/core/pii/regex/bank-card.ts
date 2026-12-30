/**
 * Bank Card & Credit Card (13-19 digit) Recognition and Luhn Mod-10 Checksum Engine
 * Complies with ISO/IEC 7812 Standard
 * @module maskra/core/pii/regex/bank-card
 */

import { PiiEntityType, type DetectedEntity } from '../../types/pii.js';

/**
 * Validates whether a numeric string conforms to the Luhn Mod-10 algorithm.
 * @param digits String containing only numeric digits (13 ~ 19 characters)
 * @returns true if strictly passing Luhn checksum and anti-spoofing filters
 */
export function isValidLuhn(digits: string): boolean {
  const len = digits.length;
  if (len < 13 || len > 19) {
    return false;
  }

  // Anti-spoofing: reject all-same digits (e.g., 0000...0, 1111...1)
  const firstChar = digits.charAt(0);
  let allSame = true;
  for (let i = 1; i < len; i++) {
    if (digits.charAt(i) !== firstChar) {
      allSame = false;
      break;
    }
  }
  if (allSame) {
    return false;
  }

  let sum = 0;
  let shouldDouble = false;

  // Traverse from right to left
  for (let i = len - 1; i >= 0; i--) {
    let digit = digits.charCodeAt(i) - 48;
    if (digit < 0 || digit > 9) {
      return false;
    }

    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }

    sum += digit;
    shouldDouble = !shouldDouble;
  }

  return sum % 10 === 0;
}

/**
 * Regex matching candidate card sequences:
 * - 13 to 19 digits
 * - Supports space or hyphen grouping (e.g. 4-4-4-4 or 6-4-4-5)
 * - Strict non-digit lookaround boundaries
 */
const BANK_CARD_REGEX =
  /(?:^|[^\d])(\d{4}[- ]\d{6}[- ]\d{5}|\d{4}[- ]?\d{4}[- ]?\d{4}[- ]?\d{1,7}|\d{13,19})(?=[^\d]|$)/g;

/**
 * Scans an OCR text line and detects validated Bank / Credit Card numbers
 * @param text The input plaintext line
 * @returns Array of DetectedEntity with exact character offsets
 */
export function detectBankCard(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  BANK_CARD_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = BANK_CARD_REGEX.exec(text)) !== null) {
    const candidateGroup = match[1];
    if (!candidateGroup) {
      continue;
    }

    // Strip spaces and hyphens to get pure digits
    const cleanDigits = candidateGroup.replace(/[- ]/g, '');

    if (isValidLuhn(cleanDigits)) {
      // Locate the exact start position of the candidate within match[0]
      const offsetInMatch = match[0].indexOf(candidateGroup);
      const startIdx = match.index + (offsetInMatch >= 0 ? offsetInMatch : 0);
      const endIdx = startIdx + candidateGroup.length;

      entities.push({
        type: PiiEntityType.CREDIT_CARD,
        text: candidateGroup,
        startIdx,
        endIdx,
        confidence: 0.99,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  return entities;
}
