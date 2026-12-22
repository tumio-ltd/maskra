/**
 * Gazetteer Trie Service (WP-106.2)
 * Manages Double-Array Trie instances for Chinese surnames and administrative divisions.
 * Memory footprint strictly optimized to <12MB.
 * @module maskra/core/pii/gazetteers/trie-service
 */

import { PiiEntityType, type DetectedEntity } from '../../types/pii.js';
import { ALL_ADMIN_DIVISIONS } from './admin-divisions.js';
import { DoubleArrayTrie } from './double-array-trie.js';
import { ALL_CHINESE_SURNAMES } from './surnames.js';

/** Singleton Double-Array Trie instances */
let surnameTrieInstance: DoubleArrayTrie | null = null;
let divisionTrieInstance: DoubleArrayTrie | null = null;

/**
 * Initializes and returns the Chinese Surnames Double-Array Trie
 */
export function getSurnameTrie(): DoubleArrayTrie {
  if (!surnameTrieInstance) {
    surnameTrieInstance = new DoubleArrayTrie();
    surnameTrieInstance.build(ALL_CHINESE_SURNAMES);
  }
  return surnameTrieInstance;
}

/**
 * Initializes and returns the National Administrative Divisions Double-Array Trie
 */
export function getDivisionTrie(): DoubleArrayTrie {
  if (!divisionTrieInstance) {
    divisionTrieInstance = new DoubleArrayTrie();
    divisionTrieInstance.build(ALL_ADMIN_DIVISIONS);
  }
  return divisionTrieInstance;
}

/**
 * Checks whether a candidate string starts with a valid Chinese surname
 * @param candidate Name string (e.g. "张伟", "欧阳震华", "仉建国")
 * @returns true if prefix matches a known surname; false otherwise
 */
export function hasValidSurnamePrefix(candidate: string): boolean {
  if (!candidate || candidate.length === 0) {
    return false;
  }
  const trie = getSurnameTrie();

  // 1. Check compound surname (first 2 chars)
  if (candidate.length >= 2) {
    const twoChars = candidate.slice(0, 2);
    if (trie.exactMatch(twoChars) >= 0) {
      return true;
    }
  }

  // 2. Check single character surname (first char)
  const firstChar = candidate.charAt(0);
  return trie.exactMatch(firstChar) >= 0;
}

/**
 * Regex matching characteristic structural address markers in Chinese
 * (e.g. 街道, 路, 大街, 巷, 弄, 号, 院, 楼, 单元, 室, 层, 座, 幢, 栋, 村, 社区)
 */
const ADDRESS_MARKERS = /[路街道号院楼弄巷里幢栋层室单元座村组庄段门牌弄堂]/;

/**
 * Regex matching subsequent Chinese address components after administrative division anchor
 */
const ADDRESS_TRAIL_REGEX =
  /^[\u4e00-\u9fa5\dA-Za-z#号院楼弄单元室道街路巷里幢栋层座\-–—]{2,50}/;

/**
 * Scans an OCR text line and detects full contiguous Chinese addresses using DATrie division anchors
 * @param text The input plaintext line
 * @returns Array of DetectedEntity with ADDRESS classification
 */
export function detectAddressesViaTrie(text: string): DetectedEntity[] {
  const divisionTrie = getDivisionTrie();
  const matches = divisionTrie.scanLongestMatches(text);

  if (matches.length === 0) {
    return [];
  }

  const entities: DetectedEntity[] = [];
  let i = 0;

  while (i < matches.length) {
    const currentMatch = matches[i]!;
    const startIdx = currentMatch.start;
    let endIdx = currentMatch.end;

    // Check if subsequent matches are adjacent or connected by address components
    while (i + 1 < matches.length) {
      const nextMatch = matches[i + 1]!;
      const gap = text.slice(endIdx, nextMatch.start);
      // If gap contains sentence delimiters (comma, semicolon, period, colon, newline), do not bridge
      if (/[,，;；。！？\r\n:：]/.test(gap)) {
        break;
      }
      // If next division match is within 15 chars (e.g. 北京市 [海淀区] [中关村])
      if (nextMatch.start <= endIdx + 15) {
        endIdx = Math.max(endIdx, nextMatch.end);
        i++;
      } else {
        break;
      }
    }

    // Expand trailing street/number/building components from endIdx ONLY if address markers exist
    const trailingText = text.slice(endIdx);
    const trailMatch = trailingText.match(ADDRESS_TRAIL_REGEX);
    if (trailMatch && trailMatch[0] && ADDRESS_MARKERS.test(trailMatch[0])) {
      // Find the end of the last address marker / alphanumeric digit
      const allMarkers = [
        ...trailMatch[0].matchAll(
          /[路街道号院楼弄巷里幢栋层室单元座村组庄段镇乡社区门牌弄堂\dA-Za-z#\-–—]/g
        ),
      ];
      const lastMarker = allMarkers[allMarkers.length - 1];
      if (lastMarker && typeof lastMarker.index === 'number') {
        const validTrailLength = lastMarker.index + lastMarker[0].length;
        endIdx += validTrailLength;
      }
    }

    const fullAddressText = text.slice(startIdx, endIdx);
    const isOrgSuffix =
      /(?:分公司|支公司|总公司|有限公司|公司|银行|分行|支行|医院|门诊部|诊所|学校|大学|机构|派出所|公安局)$/.test(
        fullAddressText
      );
    const isPrecededByOrg =
      startIdx > 0 &&
      /(?:保险|科技|实业|集团|公司|商行|分行)$/.test(
        text.slice(Math.max(0, startIdx - 4), startIdx)
      );

    // Negative clause restriction anchors: e.g. "限在重庆市销售", "销售区域: 重庆市"
    const prefixContext = text.slice(Math.max(0, startIdx - 12), startIdx);
    const isPrecededByClauseRestriction =
      /(?:限在|仅在|仅限于|限|销售区域|销售范围|使用性质|行驶区域|管辖)[\s:：]*$/.test(
        prefixContext
      );
    const suffixContext = text.slice(endIdx, Math.min(text.length, endIdx + 12));
    const isFollowedByClauseRestriction =
      /^(?:销售|承保|使用|行驶|生效|管辖|争议)/.test(suffixContext);
    const isFollowedByOrgOrHospital =
      /^(?:[\u4e00-\u9fa5]{0,6}(?:医院|中医院|卫生院|急救中心|门诊部|诊所|中心|学校|大学|分公司|支公司|银行|局|厅|院))/.test(
        suffixContext
      );

    // URL / Domain check: e.g. http://property.pingan.com/
    const surroundingSnippet = text.slice(
      Math.max(0, startIdx - 15),
      Math.min(text.length, endIdx + 15)
    );
    const isPartOfUrl =
      /(?:https?:\/\/|www\.)[^\s]*$/.test(text.slice(0, endIdx)) ||
      /https?:\/\/[^\s]+|www\.[^\s]+|[a-zA-Z0-9.-]+\.(?:com|cn|org|net)/.test(
        surroundingSnippet
      );

    // Address anchor preceding (e.g. "地址:", "住址:", "常住地址:")
    const isPrecededByAddressAnchor =
      /(?:地址|住址|住所|常住地|通讯地址|家庭住址)[\s:：]*$/.test(prefixContext);

    // Has concrete street / road / house number markers
    const hasDetailedStreetMarker = ADDRESS_MARKERS.test(fullAddressText);

    // Standalone administrative division check (e.g. just "重庆市" or "北京市" without street detail)
    const isStandaloneDivision =
      !hasDetailedStreetMarker && !isPrecededByAddressAnchor;

    // Address must be at least 5 characters, not an organization, not a clause restriction, not a URL, and not a standalone division
    if (
      fullAddressText.length >= 5 &&
      !isOrgSuffix &&
      !isPrecededByOrg &&
      !isPrecededByClauseRestriction &&
      !isFollowedByClauseRestriction &&
      !isFollowedByOrgOrHospital &&
      !isPartOfUrl &&
      !isStandaloneDivision
    ) {
      entities.push({
        type: PiiEntityType.ADDRESS,
        text: fullAddressText,
        startIdx,
        endIdx,
        confidence: 0.92,
        sourceStage: 'STAGE_2_TRIE',
      });
    }

    i++;
  }

  return entities;
}

/**
 * Calculates total combined memory footprint of both Trie instances in bytes
 */
export function getGazetteerMemoryBytes(): number {
  const sTrie = getSurnameTrie();
  const dTrie = getDivisionTrie();
  return sTrie.getMemoryUsageBytes() + dTrie.getMemoryUsageBytes();
}
