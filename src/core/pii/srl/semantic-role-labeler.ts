/**
 * Semantic Role Labeling (SRL) Corporate Entity Disambiguation Prototype (WP-108.2 / RSK-13)
 * Disambiguates corporate organizations (ORG) between public endorsing issuers (exempt)
 * and sensitive private counterparties/clients (masked).
 * @module maskra/core/pii/srl/semantic-role-labeler
 */

import { PiiEntityType, type DetectedEntity } from '../../types/pii.js';
import { getSharedWhitelistBus, WhitelistBus } from '../whitelist/whitelist-bus.js';

/** Semantic roles assigned to corporate entities */
export type CorporateSemanticRole =
  | 'ISSUER_EXEMPT' // Public issuing/underwriting authority (exempt)
  | 'COUNTERPARTY_SENSITIVE' // Private counterparty/client (sensitive privacy)
  | 'PUBLIC_ORG_EXEMPT' // Public authority/bank in whitelist (exempt)
  | 'NEUTRAL_ORG'; // Unspecified business organization

/** Detailed disambiguation decision record */
export interface SrlDisambiguationResult {
  entity: DetectedEntity;
  semanticRole: CorporateSemanticRole;
  isExempt: boolean;
  reason: string;
}

/**
 * Exempt Issuer Role Trigger Keywords (Chinese & English)
 * (Organizations following these slots are publicly endorsing carriers and must NOT be redacted)
 */
const EXEMPT_ISSUER_ROLE_REGEXES = [
  // Chinese
  /(?:承保(?:分支)?机构|分支机构|承保人|承保方|承保机构|保险人|保险公司|签发机构|出具方|销售方|开票方|开票单位|发文单位|鉴证机构|服务机构|开票人单位|服务商|代理机构|代理人(?:名称)?|经纪人|业务来源|中介机构(?:名称)?|保险中介(?:名称)?|中介名称|保险代理(?:机构)?|经办机构|出单机构|签单机构)[\s:：-]+([\u4e00-\u9fa5（）()]{2,40}(?:股份有限公司|有限责任公司|集团有限公司|有限公司|分公司|支公司|总公司|保险公司|银行|分行|支行))(?=[^\u4e00-\u9fa5]|$)/g,
  // English
  /(?:Carrier|Insurer|Issuing\s+(?:Carrier|Authority|Entity|Company)|Issued\s+by|Seller|Vendor|Service\s+Provider|Underwriter|Issuer|Agency|Broker)[\s:：-]+([A-Z][A-Za-z0-9&.,'\s-]{2,60}?\b(?:Inc\.?|Incorporated|LLC|L\.L\.C\.|Corp\.?|Corporation|Ltd\.?|Limited|Co\.,?\s*Ltd\.?|GmbH|S\.A\.|SE|PLC|Group|Company|Bank))(?=$|[^\w])/gi,
];

/**
 * Exempt Corporate Business Premises Addresses
 * (Business addresses for public institutions/issuers/branches must not be masked as private PII)
 */
const EXEMPT_CORPORATE_ADDRESS_REGEXES = [
  /(?:营业场所(?:地址)?|经营场所(?:地址)?|办公地址|注册地址|分支机构地址|机构地址|公司地址|承保机构地址|经办机构地址|服务机构地址|代理机构地址|险公司地址)[\s:：-]+([^\r\n,，;；。！？()（）]+)/g,
];

/**
 * Sensitive Counterparty Role Trigger Keywords (Chinese & English)
 * (Organizations following these slots are private clients/trade counterparties and MUST be redacted)
 */
const SENSITIVE_COUNTERPARTY_ROLE_REGEXES = [
  // Chinese
  /(?:投保单位|投保人|被保单位|被保企业|被保险人|委托方|委托单位|借款企业|借款人|购买方(?:名称)?|买方|采购单位|标的公司|客户单位|受让方|乙方(?:单位)?|客户名称)[\s:：-]+([\u4e00-\u9fa5（）()]{2,30}(?:股份有限公司|有限责任公司|科技有限公司|信息技术公司|集团有限公司|实业公司|工程公司|商贸公司|贸易公司|有限公司|商行|中心|部|厂|社|店|所))(?=[^\u4e00-\u9fa5]|$)/g,
  // English
  /(?:Insured|Policyholder|Client|Customer|Buyer|Purchaser|Counterparty|Contractor|Borrower|Applicant)[\s:：-]+([A-Z][A-Za-z0-9&.,'\s-]{2,60}?\b(?:Inc\.?|Incorporated|LLC|L\.L\.C\.|Corp\.?|Corporation|Ltd\.?|Limited|Co\.,?\s*Ltd\.?|GmbH|S\.A\.|SE|PLC))(?=$|[^\w])/gi,
];

/**
 * Standalone Corporate Organization Matchers (without immediate prefix trigger)
 */
const STANDALONE_ORG_REGEXES = [
  // Chinese
  /(?:^|[^\u4e00-\u9fa5])([\u4e00-\u9fa5（）()]{2,25}(?:股份有限公司|有限责任公司|科技有限公司|实业公司|集团有限公司|有限公司|合伙企业|事务所|保险公司))(?=[^\u4e00-\u9fa5]|$)/g,
  // English
  /(?:^|[^A-Za-z0-9&])([A-Z][A-Za-z0-9&.,'\s-]{2,50}?\b(?:Inc\.?|Incorporated|LLC|L\.L\.C\.|Corp\.?|Corporation|Ltd\.?|Limited|Co\.,?\s*Ltd\.?|GmbH|S\.A\.|SE|PLC))(?=$|[^\w])/g,
];

/**
 * Disambiguates corporate organizations in text according to Semantic Role Labeling (SRL)
 * and the 3-tier cascade WhitelistBus.
 * @param text Input plaintext line
 * @param customWhitelist Optional whitelist bus instance
 * @returns Array of SrlDisambiguationResult with explicit exemption decisions
 */
export function disambiguateCorporateEntities(
  text: string,
  customWhitelist?: WhitelistBus
): SrlDisambiguationResult[] {
  const whitelist = customWhitelist ?? getSharedWhitelistBus();
  const results: SrlDisambiguationResult[] = [];
  const coveredRanges: Array<{ start: number; end: number }> = [];

  const isCovered = (start: number, end: number): boolean =>
    coveredRanges.some((r) => start < r.end && end > r.start);

  // 1. Scan Explicit Exempt Issuer Roles (Chinese and English, highest precedence for endorsing carriers)
  for (const regex of EXEMPT_ISSUER_ROLE_REGEXES) {
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const candidate = match[1]?.trim();
      if (candidate) {
        const offset = match[0].indexOf(candidate);
        const startIdx = match.index + (offset >= 0 ? offset : 0);
        const endIdx = startIdx + candidate.length;

        if (!isCovered(startIdx, endIdx)) {
          coveredRanges.push({ start: startIdx, end: endIdx });
          results.push({
            entity: {
              type: PiiEntityType.ORG,
              text: candidate,
              startIdx,
              endIdx,
              confidence: 0.99,
              sourceStage: 'STAGE_4_WHITELIST',
            },
            semanticRole: 'ISSUER_EXEMPT',
            isExempt: true,
            reason: 'SRL_ISSUER_EXEMPT: Entity identified as public endorsing issuer / carrier',
          });
        }
      }
    }
  }

  // 1.1 Scan Explicit Exempt Corporate Business Addresses (e.g. 营业场所地址, 办公地址)
  for (const regex of EXEMPT_CORPORATE_ADDRESS_REGEXES) {
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const candidate = match[1]?.trim();
      if (candidate) {
        const offset = match[0].indexOf(candidate);
        const startIdx = match.index + (offset >= 0 ? offset : 0);
        const endIdx = startIdx + candidate.length;

        if (!isCovered(startIdx, endIdx)) {
          coveredRanges.push({ start: startIdx, end: endIdx });
          results.push({
            entity: {
              type: PiiEntityType.ADDRESS,
              text: candidate,
              startIdx,
              endIdx,
              confidence: 0.99,
              sourceStage: 'STAGE_4_WHITELIST',
            },
            semanticRole: 'ISSUER_EXEMPT',
            isExempt: true,
            reason:
              'SRL_CORPORATE_ADDRESS_EXEMPT: Entity identified as public corporate business premises address',
          });
        }
      }
    }
  }

  // 1.2 Scan Excluded Hospital Lists in Contract Terms
  const isExcludedHospitalContext =
    /(?:非指定(?:医疗机构|医院)|除外(?:医疗机构|医院)|排除(?:医疗机构|医院)|不属于(?:本保单)?赔付范围|特别约定|释义|以下医院|不予理赔|就医产生|住院津贴)/.test(
      text
    ) || /(?:医院|中医院|人民医院|卫生院)[、；;]/.test(text);
  if (isExcludedHospitalContext) {
    const EXCLUDED_HOSP_REGEX =
      /(?:^|[^\u4e00-\u9fa5])([\u4e00-\u9fa5]{2,18}(?:人民医院|中医医院|附属医院|中心医院|妇幼保健院|公立医院|红十字会医院|急救中心|卫生院|专科医院|康复医院|医院))(?=[^\u4e00-\u9fa5]|$)/g;
    let hospMatch: RegExpExecArray | null;
    while ((hospMatch = EXCLUDED_HOSP_REGEX.exec(text)) !== null) {
      const candidate = hospMatch[1]?.trim();
      if (candidate) {
        const offset = hospMatch[0].lastIndexOf(candidate);
        const startIdx = hospMatch.index + offset;
        const endIdx = startIdx + candidate.length;

        if (!isCovered(startIdx, endIdx)) {
          coveredRanges.push({ start: startIdx, end: endIdx });
          results.push({
            entity: {
              type: PiiEntityType.ORG,
              text: candidate,
              startIdx,
              endIdx,
              confidence: 0.98,
              sourceStage: 'STAGE_4_WHITELIST',
            },
            semanticRole: 'PUBLIC_ORG_EXEMPT',
            isExempt: true,
            reason:
              'SRL_EXCLUDED_HOSPITAL_EXEMPT: Excluded medical institution listed in policy terms',
          });
        }
      }
    }
  }

  // 2. Scan Explicit Whitelist Entries in text (Covers public carriers/regulators/banks across document)
  const whitelistMatches = whitelist.findMatchesInText(text);
  for (const wMatch of whitelistMatches) {
    if (!isCovered(wMatch.startIdx, wMatch.endIdx)) {
      coveredRanges.push({ start: wMatch.startIdx, end: wMatch.endIdx });
      results.push({
        entity: {
          type: PiiEntityType.ORG,
          text: wMatch.text,
          startIdx: wMatch.startIdx,
          endIdx: wMatch.endIdx,
          confidence: 0.99,
          sourceStage: 'STAGE_4_WHITELIST',
        },
        semanticRole: 'PUBLIC_ORG_EXEMPT',
        isExempt: true,
        reason: 'WHITELIST_HIT: In public corporate/carrier directory',
      });
    }
  }

  // 3. Scan Sensitive Counterparty Roles (Chinese and English)
  for (const regex of SENSITIVE_COUNTERPARTY_ROLE_REGEXES) {
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const candidate = match[1]?.trim();
      if (candidate) {
        const offset = match[0].indexOf(candidate);
        const startIdx = match.index + (offset >= 0 ? offset : 0);
        const endIdx = startIdx + candidate.length;

        if (!isCovered(startIdx, endIdx)) {
          coveredRanges.push({ start: startIdx, end: endIdx });

          // If explicitly registered in public whitelist, still allow exemption
          const isWhitelisted = whitelist.isExempt(candidate);
          results.push({
            entity: {
              type: PiiEntityType.ORG,
              text: candidate,
              startIdx,
              endIdx,
              confidence: 0.98,
              sourceStage: 'STAGE_1_ANCHOR',
            },
            semanticRole: isWhitelisted ? 'PUBLIC_ORG_EXEMPT' : 'COUNTERPARTY_SENSITIVE',
            isExempt: isWhitelisted,
            reason: isWhitelisted
              ? 'WHITELIST_HIT: Public authority or carrier override'
              : 'SRL_COUNTERPARTY_SENSITIVE: Private counterparty / client privacy',
          });
        }
      }
    }
  }

  // 3. Scan Standalone ORG entities (without semantic role slots)
  for (const regex of STANDALONE_ORG_REGEXES) {
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(text)) !== null) {
      const candidate = match[1]?.trim();
      if (candidate) {
        const offset = match[0].indexOf(candidate);
        const startIdx = match.index + (offset >= 0 ? offset : 0);
        const endIdx = startIdx + candidate.length;

        if (!isCovered(startIdx, endIdx)) {
          coveredRanges.push({ start: startIdx, end: endIdx });
          const isWhitelisted = whitelist.isExempt(candidate);

          results.push({
            entity: {
              type: PiiEntityType.ORG,
              text: candidate,
              startIdx,
              endIdx,
              confidence: isWhitelisted ? 0.99 : 0.90,
              sourceStage: 'STAGE_4_WHITELIST',
            },
            semanticRole: isWhitelisted ? 'PUBLIC_ORG_EXEMPT' : 'NEUTRAL_ORG',
            isExempt: isWhitelisted,
            reason: isWhitelisted
              ? 'WHITELIST_HIT: In public corporate/carrier directory'
              : 'NEUTRAL_ORG: General corporate entity without explicit issuer role',
          });
        }
      }
    }
  }

  return results.sort((a, b) => a.entity.startIdx - b.entity.startIdx);
}

/**
 * Convenience filter returning only sensitive non-exempt corporate entities
 * to be passed to coordinate interpolation and physical redaction.
 * @param text Input plaintext line
 * @param customWhitelist Optional whitelist bus instance
 * @returns Array of DetectedEntity requiring masking
 */
export function detectSensitiveCorporateEntities(
  text: string,
  customWhitelist?: WhitelistBus
): DetectedEntity[] {
  const disambiguated = disambiguateCorporateEntities(text, customWhitelist);
  return disambiguated.filter((res) => !res.isExempt).map((res) => res.entity);
}
