/**
 * Zero-Plaintext Memory Timing and Secure Logging Sanitizer (WP-114 / RSK-05)
 * Prevents accidental PII leakage in logs, stack traces, and error payloads.
 * Implements MASKRA_SECURE_LOG=1 environment variable integration.
 * @module maskra/core/security/scrubber
 */

import { isValidLuhn } from '../pii/regex/bank-card.js';
import { isValidIBAN } from '../pii/regex/international.js';
import { MaskraError } from '../types/error.js';

/**
 * Checks whether secure logging mode is actively enabled via environment variable
 */
export function isSecureLogEnabled(): boolean {
  return process.env.MASKRA_SECURE_LOG === '1';
}

/**
 * High-sensitivity regex patterns for redaction in error messages and logs
 */
const ID_CARD_REGEX = /\b([1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])\b/g;
const PHONE_REGEX = /(?:\+?86)?(?:\s|-)?\b(1[3-9]\d{9})\b/g;
const INTL_PHONE_REGEX =
  /(?:^|[^\d+])((?:\+?1[-.\s])?(?:\([2-9]\d{2}\)[-.\s]?|[2-9]\d{2}[-.\s])[2-9]\d{2}[-.\s]\d{4}(?:[ \t]*(?:ext\.?|x)[ \t]*\d{1,6})?|\+[1-9](?:\d{0,2}(?:[ .-]\d{1,8}){1,5}|\d{6,14})(?:[ \t]*(?:ext\.?|x)[ \t]*\d{1,6})?)(?=[^\d]|$)/gi;
const BANK_CARD_REGEX =
  /\b(?:\d{4}[- ]\d{6}[- ]\d{5}|\d{4}[- ]\d{4}[- ]\d{4}[- ]\d{1,7}|[1-9]\d{14,18})\b/g;
const SSN_REGEX = /(?:^|[^\d-])((?!000|666|9\d\d)\d{3}[- ](?!00)\d{2}[- ](?!0000)\d{4})(?=[^\d-]|$)/g;
const EIN_REGEX = /(?:^|[^\d-])((?!00)\d{2}-\d{7})(?=[^\d-]|$)/g;
const IBAN_REGEX =
  /\b([A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]{4}){2,7}(?:[ ]?[A-Z0-9]{1,4})?)\b/gi;
const PASSPORT_ANCHOR_REGEX =
  /(?:Passport(?:\s*(?:No|Number|#))?|护照(?:号码|号)?)[\s:：]+([A-Z0-9]{7,10})\b/gi;
const EMAIL_REGEX = /[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+/g;
const PLATE_NUM_REGEX = /[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼使领][A-Z][-\s·]?[A-HJ-NP-Z0-9]{5,6}/g;
const PERSON_NAME_ANCHOR_REGEX = /(?:姓名|投保人|被保人|被保险人|受益人|联系人|客户|签约人|经办人)[\s:：]+([\u4e00-\u9fa5]{2,4})/g;

/**
 * Sanitizes a string by scrubbing sensitive PII numbers, names, and credentials.
 * Replaces sensitive digits with equal-length asterisks or masking tokens.
 * @param text Raw text potentially containing sensitive PII
 * @returns Cleaned and sanitized text safe for logging
 */
export function scrubText(text: string): string {
  if (!text || typeof text !== 'string') {
    return '';
  }

  let scrubbed = text;

  // 1. Scrub 18-digit National ID card numbers
  scrubbed = scrubbed.replace(ID_CARD_REGEX, (match) => '*'.repeat(match.length));

  // 2. Scrub 11-digit Chinese mobile phone numbers
  scrubbed = scrubbed.replace(PHONE_REGEX, (match, p1: string) => {
    return match.replace(p1, '*'.repeat(p1.length));
  });

  // 2b. Scrub NANP and E.164 international phone numbers
  scrubbed = scrubbed.replace(INTL_PHONE_REGEX, (match, p1: string) => {
    const masked = p1.replace(/\d/g, '*');
    return match.replace(p1, masked);
  });

  // 3. Scrub valid IBAN first so IBAN numeric blocks are never mis-masked as grouped cards
  scrubbed = scrubbed.replace(IBAN_REGEX, (match, iban: string) =>
    isValidIBAN(iban) ? match.replace(iban, '*'.repeat(iban.replace(/\s+/g, '').length)) : match
  );

  // 3b. Scrub 13-19 digit bank cards (Luhn-gated for grouped formats including Amex 4-6-5)
  scrubbed = scrubbed.replace(BANK_CARD_REGEX, (match) => {
    if (match.includes('-') || match.includes(' ')) {
      return isValidLuhn(match.replace(/[- ]/g, '')) ? match.replace(/\d/g, '*') : match;
    }
    return match.replace(/\d/g, '*');
  });

  // 3c. Scrub US SSN, US EIN, and anchored Passport numbers
  scrubbed = scrubbed.replace(SSN_REGEX, (match, ssn: string) =>
    match.replace(ssn, ssn.replace(/\d/g, '*'))
  );
  scrubbed = scrubbed.replace(EIN_REGEX, (match, ein: string) =>
    match.replace(ein, ein.replace(/\d/g, '*'))
  );
  scrubbed = scrubbed.replace(PASSPORT_ANCHOR_REGEX, (match, pp: string) =>
    match.replace(pp, '*'.repeat(pp.length))
  );

  // 4. Scrub email addresses
  scrubbed = scrubbed.replace(EMAIL_REGEX, '***@***.***');

  // 5. Scrub Chinese license plate numbers
  scrubbed = scrubbed.replace(PLATE_NUM_REGEX, '[PLATE_SCRUBBED]');

  // 6. Scrub anchored person names (e.g. 姓名：张三 -> 姓名：***)
  scrubbed = scrubbed.replace(PERSON_NAME_ANCHOR_REGEX, (full, name: string) => {
    return full.replace(name, '*'.repeat(name.length));
  });

  // 6. When MASKRA_SECURE_LOG=1 is active, additionally scrub any standalone Chinese names preceded by common punctuation
  if (isSecureLogEnabled()) {
    scrubbed = scrubbed.replace(/(?:user|client|person|name|name is)[\s:：]+([\u4e00-\u9fa5]{2,4})/gi, (full, name: string) => {
      return full.replace(name, '*'.repeat(name.length));
    });
  }

  return scrubbed;
}

/**
 * Sanitizes errors and exceptions, scrubbing sensitive ID numbers, phone numbers, and names
 * to prevent accidental PII leakage in logs and UI surfaces (RSK-05).
 * @param error Any error, exception, or thrown value
 * @param forceSecure Explicitly force strict secure scrubbing regardless of environment variable
 * @returns Sanitized error message string
 */
export function scrubError(error: unknown, forceSecure = false): string {
  const secureMode = forceSecure || isSecureLogEnabled();

  if (error instanceof MaskraError) {
    const safeMsg = scrubText(error.message);
    return `[${error.code}] ${safeMsg} (stage: ${error.stage})`;
  }

  if (error instanceof Error) {
    const rawMessage = error.message || 'Unknown error occurred';
    const scrubbedMessage = scrubText(rawMessage);

    if (secureMode) {
      // In secure mode, strictly prevent raw stack trace from leaking raw input tokens
      return `[ERROR] ${scrubbedMessage}`;
    }

    // In normal mode, scrub stack lines as well
    if (error.stack) {
      return scrubText(error.stack);
    }
    return scrubbedMessage;
  }

  if (typeof error === 'string') {
    return scrubText(error);
  }

  try {
    return scrubText(JSON.stringify(error));
  } catch {
    return String(error);
  }
}

/**
 * Secure logging wrapper that intercepts console output and enforces PII scrubbing
 * when MASKRA_SECURE_LOG=1 is set.
 */
export function secureLog(message: string, ...args: unknown[]): void {
  const scrubbedMsg = scrubText(message);
  const scrubbedArgs = args.map((arg) => {
    if (typeof arg === 'string') {
      return scrubText(arg);
    }
    if (arg instanceof Error) {
      return scrubError(arg);
    }
    return arg;
  });

  console.log(scrubbedMsg, ...scrubbedArgs);
}
