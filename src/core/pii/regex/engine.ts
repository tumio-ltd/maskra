/**
 * Unified High-Precision Regular Expression PII Engine
 * Aggregates Chinese ID cards, phone numbers, bank cards (Luhn), USCC (GB 32100),
 * US SSN, ICAO 9303 MRZ Passports, ISO 13616 IBAN, and US Tax ID / EIN.
 * @module maskra/core/pii/regex/engine
 */

import type { OcrTextLine } from '../../types/ocr.js';
import { PiiEntityType, type DetectedEntity, type IPiiDetector } from '../../types/pii.js';
import { detectBankCard } from './bank-card.js';
import { detectIdCard } from './id-card.js';
import {
  detectAbaRouting,
  detectCanadianSIN,
  detectEuVatId,
  detectFrenchNir,
  detectGermanIdNr,
  detectIBAN,
  detectITIN,
  detectPassport,
  detectSSN,
  detectTaxId,
  detectUkNino,
  detectUkSortCode,
} from './international.js';
import { detectPhone } from './phone.js';
import { detectUSCC } from './uscc.js';
import {
  detectEngineNumber,
  detectPlateNumber,
  detectVIN,
} from './vehicle.js';

/**
 * Priority ranking for entity collision arbitration when two regex patterns match overlapping offsets.
 * Higher number means higher priority.
 */
const ENTITY_PRIORITY: Record<string, number> = {
  ID_CARD: 10,
  USCC: 9,
  PASSPORT: 8,
  CUSTOM: 8,
  IBAN: 7,
  EMAIL: 7,
  CREDIT_CARD: 6,
  CORP_BANK_ACCOUNT: 6,
  SSN: 5,
  PHONE: 4,
  TAX_ID: 3,
};

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

export function detectEmail(text: string): DetectedEntity[] {
  if (!text || text.length === 0) return [];
  EMAIL_REGEX.lastIndex = 0;
  const entities: DetectedEntity[] = [];
  let match: RegExpExecArray | null;
  while ((match = EMAIL_REGEX.exec(text)) !== null) {
    entities.push({
      type: PiiEntityType.EMAIL,
      text: match[0],
      startIdx: match.index,
      endIdx: match.index + match[0].length,
      confidence: 0.99,
      sourceStage: 'STAGE_1_REGEX',
    });
  }
  return entities;
}

/**
 * High-Precision Regular Expression PII Detection Engine (Stage 1)
 */
export class RegexPiiEngine implements IPiiDetector {
  private whitelist: Set<string> = new Set();

  /**
   * Constructs the regex PII engine, optionally preloading a whitelist
   * @param initialWhitelist Optional initial whitelist of exempt entity texts
   */
  public constructor(initialWhitelist?: string[]) {
    if (initialWhitelist) {
      for (const item of initialWhitelist) {
        this.whitelist.add(item.trim());
      }
    }
  }

  /**
   * Registers domain exclusion whitelist terms
   * @param whitelist Array of terms or JSON string representation
   */
  public async loadWhitelist(whitelist: string[] | string): Promise<void> {
    if (typeof whitelist === 'string') {
      try {
        const parsed = JSON.parse(whitelist) as unknown;
        if (Array.isArray(parsed)) {
          for (const item of parsed) {
            if (typeof item === 'string') {
              this.whitelist.add(item.trim());
            }
          }
        }
      } catch {
        // Treat as comma/line-separated string if not valid JSON
        const items = whitelist.split(/[\r\n,]+/);
        for (const item of items) {
          const trimmed = item.trim();
          if (trimmed.length > 0) {
            this.whitelist.add(trimmed);
          }
        }
      }
    } else if (Array.isArray(whitelist)) {
      for (const item of whitelist) {
        this.whitelist.add(item.trim());
      }
    }
  }

  /**
   * Clears the current whitelist cache
   */
  public clearWhitelist(): void {
    this.whitelist.clear();
  }

  /**
   * Synchronously detects all high-precision regex PII entities in a text string
   * @param text The input plaintext line
   * @returns Non-overlapping array of DetectedEntity sorted by startIdx
   */
  public detectText(text: string): DetectedEntity[] {
    if (!text || text.length === 0) {
      return [];
    }

    // 1. Collect candidate matches from all specialized detectors
    const candidates: DetectedEntity[] = [
      ...detectIdCard(text),
      ...detectPhone(text),
      ...detectBankCard(text),
      ...detectUSCC(text),
      ...detectPlateNumber(text),
      ...detectVIN(text),
      ...detectEngineNumber(text),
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
      ...detectEmail(text),
    ];

    if (candidates.length === 0) {
      return [];
    }

    // 2. Filter out entities matching the whitelist
    const filtered =
      this.whitelist.size > 0
        ? candidates.filter((entity) => !this.whitelist.has(entity.text.trim()))
        : candidates;

    if (filtered.length <= 1) {
      return filtered;
    }

    // 3. Sort candidates: primary by startIdx ascending, secondary by priority / span length descending
    filtered.sort((a, b) => {
      if (a.startIdx !== b.startIdx) {
        return a.startIdx - b.startIdx;
      }
      const prioA = ENTITY_PRIORITY[a.type] ?? 0;
      const prioB = ENTITY_PRIORITY[b.type] ?? 0;
      if (prioA !== prioB) {
        return prioB - prioA;
      }
      return b.endIdx - b.startIdx - (a.endIdx - a.startIdx);
    });

    // 4. Resolve overlapping spans (greedy collision arbitration)
    const result: DetectedEntity[] = [];
    for (const candidate of filtered) {
      const last = result[result.length - 1];
      if (!last) {
        result.push(candidate);
        continue;
      }

      // Check if candidate overlaps with last added entity
      if (candidate.startIdx < last.endIdx) {
        // Overlap detected: compare priority and confidence
        const lastPrio = ENTITY_PRIORITY[last.type] ?? 0;
        const candPrio = ENTITY_PRIORITY[candidate.type] ?? 0;

        if (candPrio > lastPrio) {
          // Replace last with candidate
          result[result.length - 1] = candidate;
        } else if (candPrio === lastPrio) {
          // Equal priority: pick longer span or higher confidence
          const lastLen = last.endIdx - last.startIdx;
          const candLen = candidate.endIdx - candidate.startIdx;
          if (candLen > lastLen || (candLen === lastLen && candidate.confidence > last.confidence)) {
            result[result.length - 1] = candidate;
          }
        }
        // Otherwise ignore candidate
      } else {
        result.push(candidate);
      }
    }

    return result;
  }

  /**
   * Synchronously detects sensitive entities in an OCR text line
   * @param line OCR text line object
   * @returns Array of DetectedEntity
   */
  public detectLineSync(line: OcrTextLine): DetectedEntity[] {
    return this.detectText(line.text);
  }

  /**
   * Detects sensitive entities on a single OCR line (IPiiDetector contract)
   * @param line OCR text line
   * @param _context Optional multi-line context
   */
  public async detect(
    line: OcrTextLine,
    _context?: OcrTextLine[]
  ): Promise<DetectedEntity[]> {
    return Promise.resolve(this.detectLineSync(line));
  }

  /**
   * Batch detection interface across multiple OCR text lines (IPiiDetector contract)
   * @param lines Array of OCR text lines
   */
  public async detectBatch(
    lines: OcrTextLine[]
  ): Promise<Map<OcrTextLine, DetectedEntity[]>> {
    const results = new Map<OcrTextLine, DetectedEntity[]>();
    for (const line of lines) {
      results.set(line, this.detectLineSync(line));
    }
    return Promise.resolve(results);
  }
}
