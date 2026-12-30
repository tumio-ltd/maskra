/**
 * International Phone Number Recognition Engine
 * Supports Mainland China mobile (+86 / 1[3-9]x), North American (NANP / +1),
 * ITU-T E.164 international numbers, UK formatted numbers, and anchored EU local numbers.
 * @module maskra/core/pii/regex/phone
 */

import { PiiEntityType, type DetectedEntity } from '../../types/pii.js';

/**
 * Regex for Mainland China 11-digit mobile phone numbers:
 * - Optional +86, 0086, or 86 country prefix
 * - Optional separator (space, hyphen) after prefix and within digits (3-4-4 grouping)
 * - Strict boundaries to avoid partial extraction from longer numeric sequences
 */
const CN_PHONE_REGEX =
  /(?:^|[^\d+])(?:\+?86[- ]?|0086[- ]?)?(1[3-9]\d)(?:[- ]?(\d{4})[- ]?|(\d{4}))(\d{4})(?=[^\d]|$)/g;

/**
 * North American Numbering Plan (NANP) phone regex:
 * - Optional +1 / 1 country prefix
 * - Requires either parentheses around area code OR explicit separators (-, ., space)
 *   to avoid false positives on 10-digit timestamps, policy IDs, or order numbers
 * - Optional trailing extension (ext., ext, x + 1-6 digits)
 */
const NANP_PHONE_REGEX =
  /(?:^|[^\d+])((?:\+?1[-.\s])?(?:\(\d{3}\)[-.\s]?\d{3}[-.\s]\d{4}|\d{3}[-.\s]\d{3}[-.\s]\d{4})(?:[ \t]*(?:ext\.?|x)[ \t]*\d{1,6})?)(?=[^\d]|$)/gi;

/**
 * ITU-T E.164 international phone regex (requires explicit leading '+').
 * Matches grouped (e.g., +44 7700 900123, +49 30 12345678) or continuous (+447700900123)
 * with optional extension suffix.
 */
const E164_PHONE_REGEX =
  /(?:^|[^\dA-Za-z+])(\+[1-9](?:\d{0,2}(?:[ .-]\d{1,8}){1,5}|\d{6,14})(?:[ \t]*(?:ext\.?|x)[ \t]*\d{1,6})?)(?=[^\d]|$)/gi;

/**
 * High-signal formatted UK mobile/landline numbers (mandatory separator prevents bare ID collisions).
 */
const UK_LOCAL_PHONE_REGEX =
  /(?:^|[^\d+])(0(?:7\d{3}[- ]\d{6}|2\d[- ]\d{4}[- ]\d{4})(?:[ \t]*(?:ext\.?|x)[ \t]*\d{1,6})?)(?=[^\d]|$)/gi;

/**
 * Anchored European/local phone numbers (requires explicit label such as Tel/Phone/Mobile/Fax).
 */
const ANCHORED_LOCAL_PHONE_REGEX =
  /(?:^|[^A-Za-z])(?:Tel(?:ephone)?|Phone|Mobile|Mob|Fax)\.?\s*[:#]?\s*(\d{2,5}(?:[-. ]\d{2,8}){1,4}(?:[ \t]*(?:ext\.?|x)[ \t]*\d{1,6})?)(?=[^\d]|$)/gi;

const EXTENSION_SUFFIX_REGEX = /[ \t]*(?:ext\.?|x)[ \t]*\d{1,6}$/i;

/**
 * Normalizes and validates whether an 11-digit string is a plausible Chinese mobile number.
 */
export function isValidChineseMobile(digits: string): boolean {
  if (digits.length !== 11) {
    return false;
  }
  return /^1[3-9]\d{9}$/.test(digits);
}

/**
 * Validates a North American Numbering Plan (NANP) phone number.
 * Checks 10 core digits (or 11 with leading '1'), NPA/NXX leading digits [2-9],
 * and rejects N11 service codes (211-911).
 */
export function isValidNanpPhone(raw: string): boolean {
  const withoutExt = raw.replace(EXTENSION_SUFFIX_REGEX, '');
  const digits = withoutExt.replace(/\D/g, '');
  const core = digits.length === 11 && digits.startsWith('1') ? digits.slice(1) : digits;
  if (core.length !== 10) {
    return false;
  }
  const npa = core.slice(0, 3);
  const nxx = core.slice(3, 6);
  if (!/^[2-9]\d{2}$/.test(npa) || !/^[2-9]\d{2}$/.test(nxx)) {
    return false;
  }
  if (/^[2-9]11$/.test(npa) || /^[2-9]11$/.test(nxx)) {
    return false;
  }
  return true;
}

/**
 * Validates an E.164 international phone number (7-15 digits excluding extension).
 */
export function isValidE164Phone(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed.startsWith('+')) {
    return false;
  }
  const withoutExt = trimmed.replace(EXTENSION_SUFFIX_REGEX, '');
  const digits = withoutExt.replace(/\D/g, '');
  return digits.length >= 7 && digits.length <= 15 && /^[1-9]/.test(digits);
}

/**
 * Scans an OCR text line and detects validated Mainland China mobile phone numbers.
 */
export function detectChineseMobile(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  CN_PHONE_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = CN_PHONE_REGEX.exec(text)) !== null) {
    const fullMatch = match[0];
    const prefix1 = match[1] ?? '';
    const mid1 = match[2] ?? match[3] ?? '';
    const suffix1 = match[4] ?? '';
    const rawNumber = `${prefix1}${mid1}${suffix1}`;

    if (isValidChineseMobile(rawNumber)) {
      const leadingCharOffset = fullMatch.search(/\+?86|1[3-9]/);
      const startIdx = match.index + (leadingCharOffset >= 0 ? leadingCharOffset : 0);
      const matchedContent = fullMatch.slice(leadingCharOffset >= 0 ? leadingCharOffset : 0);
      const digitsOnly = matchedContent.match(/\d/g);
      if (digitsOnly && digitsOnly.length >= 11) {
        let lastDigitPos = -1;
        for (let i = matchedContent.length - 1; i >= 0; i--) {
          const ch = matchedContent.charCodeAt(i);
          if (ch >= 48 && ch <= 57) {
            lastDigitPos = i;
            break;
          }
        }
        const endIdx = startIdx + lastDigitPos + 1;
        entities.push({
          type: PiiEntityType.PHONE,
          text: text.slice(startIdx, endIdx),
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

/**
 * Detects North American (NANP) phone numbers in text with exact character offsets.
 */
export function detectNanpPhone(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  NANP_PHONE_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = NANP_PHONE_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate && isValidNanpPhone(candidate)) {
      const offset = match[0].indexOf(candidate);
      const startIdx = match.index + (offset >= 0 ? offset : 0);
      entities.push({
        type: PiiEntityType.PHONE,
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

/**
 * Detects explicit '+' prefixed E.164 international phone numbers in text.
 */
export function detectE164Phone(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  E164_PHONE_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = E164_PHONE_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (!candidate || !isValidE164Phone(candidate)) {
      continue;
    }
    // Reject obvious ISO date-like sequences accidentally prefixed with '+'
    const digits = candidate.replace(EXTENSION_SUFFIX_REGEX, '').replace(/\D/g, '');
    if (digits.startsWith('1') && digits.length === 11 && !isValidNanpPhone(candidate)) {
      continue;
    }
    const offset = match[0].indexOf(candidate);
    const startIdx = match.index + (offset >= 0 ? offset : 0);
    entities.push({
      type: PiiEntityType.PHONE,
      text: candidate,
      startIdx,
      endIdx: startIdx + candidate.length,
      confidence: 0.97,
      sourceStage: 'STAGE_1_REGEX',
    });
  }

  return entities;
}

function detectRegionalPhone(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];

  UK_LOCAL_PHONE_REGEX.lastIndex = 0;
  let ukMatch: RegExpExecArray | null;
  while ((ukMatch = UK_LOCAL_PHONE_REGEX.exec(text)) !== null) {
    const candidate = ukMatch[1];
    if (candidate) {
      const offset = ukMatch[0].indexOf(candidate);
      const startIdx = ukMatch.index + (offset >= 0 ? offset : 0);
      entities.push({
        type: PiiEntityType.PHONE,
        text: candidate,
        startIdx,
        endIdx: startIdx + candidate.length,
        confidence: 0.95,
        sourceStage: 'STAGE_1_REGEX',
      });
    }
  }

  ANCHORED_LOCAL_PHONE_REGEX.lastIndex = 0;
  let locMatch: RegExpExecArray | null;
  while ((locMatch = ANCHORED_LOCAL_PHONE_REGEX.exec(text)) !== null) {
    const candidate = locMatch[1];
    if (!candidate) {
      continue;
    }
    const digits = candidate.replace(EXTENSION_SUFFIX_REGEX, '').replace(/\D/g, '');
    // Reject SSN (9-digit 3-2-4) / short codes; require 8-13 digits
    if (digits.length < 8 || digits.length > 13) {
      continue;
    }
    const offset = locMatch[0].lastIndexOf(candidate);
    const startIdx = locMatch.index + (offset >= 0 ? offset : 0);
    entities.push({
      type: PiiEntityType.PHONE,
      text: candidate,
      startIdx,
      endIdx: startIdx + candidate.length,
      confidence: 0.93,
      sourceStage: 'STAGE_1_REGEX',
    });
  }

  return entities;
}

/**
 * Unified phone detector combining Mainland China mobile, NANP, E.164, UK formatted,
 * and anchored European local phone numbers with greedy non-overlapping arbitration.
 */
export function detectPhone(text: string): DetectedEntity[] {
  if (!text) {
    return [];
  }

  const candidates: DetectedEntity[] = [
    ...detectChineseMobile(text),
    ...detectNanpPhone(text),
    ...detectE164Phone(text),
    ...detectRegionalPhone(text),
  ];

  if (candidates.length <= 1) {
    return candidates;
  }

  candidates.sort((a, b) => {
    if (a.startIdx !== b.startIdx) {
      return a.startIdx - b.startIdx;
    }
    const lenDiff = b.endIdx - b.startIdx - (a.endIdx - a.startIdx);
    if (lenDiff !== 0) {
      return lenDiff;
    }
    return b.confidence - a.confidence;
  });

  const resolved: DetectedEntity[] = [];
  for (const cand of candidates) {
    const last = resolved[resolved.length - 1];
    if (!last || cand.startIdx >= last.endIdx) {
      resolved.push(cand);
      continue;
    }
    const lastLen = last.endIdx - last.startIdx;
    const candLen = cand.endIdx - cand.startIdx;
    if (candLen > lastLen || (candLen === lastLen && cand.confidence > last.confidence)) {
      resolved[resolved.length - 1] = cand;
    }
  }

  return resolved;
}
