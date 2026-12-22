/**
 * Anchor Guidance and Double-Array Trie Multi-Source Collision Arbiter (WP-106.3)
 * Fuses prefix anchors with DATrie gazetteers (surnames & administrative divisions)
 * and boosts combined candidate confidence to 0.99.
 * @module maskra/core/pii/anchors/anchor-trie-arbiter
 */

import type { OcrTextLine } from '../../types/ocr.js';
import {
  PiiEntityType,
  type DetectedEntity,
  type IPiiDetector,
} from '../../types/pii.js';
import {
  detectAddressesViaTrie,
  hasValidSurnamePrefix,
} from '../gazetteers/trie-service.js';
import { detectAnchoredEntities } from './anchor-detector.js';

/**
 * Fuses candidate entities detected via document prefix anchors and Double-Array Trie gazetteers.
 * When both anchor window and Trie gazetteer hit simultaneously, confidence is boosted to 0.99.
 * @param text Input plaintext line
 * @returns Array of disambiguated and confidence-boosted DetectedEntity
 */
export function detectAnchorsAndTrie(text: string): DetectedEntity[] {
  if (!text || text.length === 0) {
    return [];
  }

  // 1. Detect candidate entities via prefix anchors (PERSON, PERSON_EN, ADDRESS)
  const anchorEntities = detectAnchoredEntities(text);

  // 2. Detect candidate entities via DATrie administrative divisions (ADDRESS)
  const trieAddressEntities = detectAddressesViaTrie(text);

  // 3. Process and arbitrate PERSON entities
  const arbitratedPersons: DetectedEntity[] = [];
  for (const entity of anchorEntities) {
    if (entity.type === PiiEntityType.PERSON) {
      const hasSurname = hasValidSurnamePrefix(entity.text);
      if (hasSurname) {
        // Multi-source collision hit (Anchor + Gazetteer Surname): boost confidence to 0.99
        arbitratedPersons.push({
          ...entity,
          confidence: 0.99,
          sourceStage: 'STAGE_1_ANCHOR',
        });
      } else {
        // Anchor hit but no matching surname in gazetteer: retain base confidence
        arbitratedPersons.push(entity);
      }
    } else if (entity.type === PiiEntityType.PERSON_EN) {
      arbitratedPersons.push(entity);
    }
  }

  // 4. Process and fuse ADDRESS entities from both Anchor and Trie detectors
  const rawAddresses: DetectedEntity[] = [
    ...anchorEntities.filter((e) => e.type === PiiEntityType.ADDRESS),
    ...trieAddressEntities,
  ];

  const arbitratedAddresses: DetectedEntity[] = [];
  if (rawAddresses.length > 0) {
    // Sort addresses by startIdx ascending, then by span length descending
    rawAddresses.sort((a, b) => {
      if (a.startIdx !== b.startIdx) {
        return a.startIdx - b.startIdx;
      }
      return b.endIdx - b.startIdx - (a.endIdx - a.startIdx);
    });

    for (const addr of rawAddresses) {
      const last = arbitratedAddresses[arbitratedAddresses.length - 1];
      if (!last) {
        arbitratedAddresses.push(addr);
        continue;
      }

      // Check if overlapping or adjacent
      if (addr.startIdx <= last.endIdx) {
        // Merge into maximal span
        const newStart = Math.min(last.startIdx, addr.startIdx);
        const newEnd = Math.max(last.endIdx, addr.endIdx);
        const mergedText = text.slice(newStart, newEnd);

        // If either was anchored and either was trie-backed, boost confidence to 0.99
        const isMultiSource =
          (last.sourceStage === 'STAGE_1_ANCHOR' && addr.sourceStage === 'STAGE_2_TRIE') ||
          (last.sourceStage === 'STAGE_2_TRIE' && addr.sourceStage === 'STAGE_1_ANCHOR') ||
          last.confidence === 0.99 ||
          addr.confidence === 0.99;

        arbitratedAddresses[arbitratedAddresses.length - 1] = {
          type: PiiEntityType.ADDRESS,
          text: mergedText,
          startIdx: newStart,
          endIdx: newEnd,
          confidence: isMultiSource ? 0.99 : Math.max(last.confidence, addr.confidence),
          sourceStage: 'STAGE_1_ANCHOR',
        };
      } else {
        arbitratedAddresses.push(addr);
      }
    }
  }

  // 5. Collect other anchored entities (e.g. CUSTOM policy numbers)
  const otherAnchored = anchorEntities.filter(
    (e) =>
      e.type !== PiiEntityType.PERSON &&
      e.type !== PiiEntityType.PERSON_EN &&
      e.type !== PiiEntityType.ADDRESS
  );

  // 6. Combine and resolve any cross-type overlaps
  const allEntities = [...arbitratedPersons, ...arbitratedAddresses, ...otherAnchored];
  allEntities.sort((a, b) => {
    if (a.startIdx !== b.startIdx) {
      return a.startIdx - b.startIdx;
    }
    return b.confidence - a.confidence;
  });

  const finalResults: DetectedEntity[] = [];
  for (const entity of allEntities) {
    const last = finalResults[finalResults.length - 1];
    if (!last) {
      finalResults.push(entity);
      continue;
    }

    if (entity.startIdx < last.endIdx) {
      // Overlap: keep the one with higher confidence or longer span
      if (entity.confidence > last.confidence) {
        finalResults[finalResults.length - 1] = entity;
      }
    } else {
      finalResults.push(entity);
    }
  }

  return finalResults;
}

/**
 * Anchor & Trie Gazetteer Composite Detector Class (IPiiDetector implementation)
 */
export class AnchorTrieDetector implements IPiiDetector {
  private whitelist: Set<string> = new Set();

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

  public detectSync(text: string): DetectedEntity[] {
    const detected = detectAnchorsAndTrie(text);
    if (this.whitelist.size === 0) {
      return detected;
    }
    return detected.filter((e) => !this.whitelist.has(e.text.trim()));
  }

  public async detect(
    line: OcrTextLine,
    _context?: OcrTextLine[]
  ): Promise<DetectedEntity[]> {
    return Promise.resolve(this.detectSync(line.text));
  }

  public async detectBatch(
    lines: OcrTextLine[]
  ): Promise<Map<OcrTextLine, DetectedEntity[]>> {
    const results = new Map<OcrTextLine, DetectedEntity[]>();
    for (const line of lines) {
      results.set(line, this.detectSync(line.text));
    }
    return Promise.resolve(results);
  }
}
