/**
 * Policy & Business Document Prefix Anchor Guidance Detector (WP-106.1)
 * Detects sensitive personal names and addresses guided by high-confidence domain anchors.
 * @module maskra/core/pii/anchors/anchor-detector
 */

import { PiiEntityType, type DetectedEntity } from '../../types/pii.js';

/**
 * Common non-person words that frequently follow person anchors in policy forms
 * (e.g. "受益人：法定", "投保人：本人", "被保险人：同上")
 */
export const PERSON_STOP_WORDS = new Set([
  '本人',
  '同上',
  '法定',
  '法定继承人',
  '未指定',
  '同投保人',
  '详见附表',
  '见合同',
  '无',
  '不详',
  '客户',
  '公司',
  '单位',
  '机构',
  '保全',
  '姓名',
  '电话',
  '手机',
  '地址',
  '证件',
  '性别',
  '年龄',
  '国籍',
  '职业',
  '关系',
  '比例',
  '份额',
]);

/**
 * Chinese person name anchor regex matching keywords like 投保人, 被保险人, 受益人, etc.
 * Captures 2 to 4 Chinese characters immediately following delimiter.
 */
const CHINESE_PERSON_ANCHOR_REGEX =
  /(?:投保人(?:姓名)?|被保险人(?:姓名)?|被保人(?:姓名)?|主被保险人|连带被保险人|受益人(?:姓名)?|关系人|联系人(?:姓名)?|经办人(?:姓名)?|客户姓名|签约人|法定代表人|负责人|姓名)[\s:：-]+([\u4e00-\u9fa5]{2,4})(?=[^\u4e00-\u9fa5]|$)/g;

/**
 * English person name anchor regex matching keywords like Policyholder, Insured, Beneficiary, etc.
 * Captures 2 to 4 capitalized English words (e.g. "John Doe", "Anna Maria Eriksson").
 */
const ENGLISH_PERSON_ANCHOR_REGEX =
  /(?:Policyholder(?:\s*Name)?|Insured(?:\s*Name)?|Beneficiary(?:\s*Name)?|Applicant(?:\s*Name)?|Client(?:\s*Name)?|Contact(?:\s*Person)?|Full\s*Name)[\s:：-]+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,3})(?=[^A-Za-z]|$)/g;

/**
 * Chinese address anchor regex matching keywords like 住址, 通信地址, 居住地址, 联系地址, etc.
 * Captures address string until common terminating punctuation (逗号、句号、分号、括号或行尾).
 */
const CHINESE_ADDRESS_ANCHOR_REGEX =
  /(?:通信地址|通讯地址|联系地址|居住地址|户籍地址|家庭住址|投保人地址|被保人地址|房屋坐落|现住址|住址|(?<!(?:营业场所|经营场所|办公|注册|分支机构|机构|承保机构|服务机构|代理机构|经办机构|官网|网络|网页|公司|险公司))地址)[\s:：-]+([^\r\n,，;；。！？()（）]+)/g;

/**
 * Policy / Contract Number Anchor regex
 * Matches: 保单号, 保险单号, 投保单号, 批单号, 申请单号, 保单编号, 合同编号, 确认书号, Policy No, etc.
 * Captures 8 to 30 alphanumeric characters / hyphens.
 */
const POLICY_NUMBER_ANCHOR_REGEX =
  /(?:保单号(?:码)?|保险单号(?:码)?|投保单号(?:码)?|批单号(?:码)?|申请单号(?:码)?|保单编号|合同编号|确认书号|Policy\s*(?:No\.?|Number))[\s:：-]+([A-Za-z0-9\-_]{8,30})(?=[^\w\-_]|$)/gi;

/**
 * Scans an OCR text line and detects sensitive entities guided by document prefix anchors.
 * @param text Plaintext line from OCR
 * @returns Array of DetectedEntity identified by anchor guidance
 */
export function detectAnchoredEntities(text: string): DetectedEntity[] {
  const entities: DetectedEntity[] = [];
  const coveredRanges: Array<{ start: number; end: number }> = [];

  const isCovered = (start: number, end: number): boolean =>
    coveredRanges.some((r) => start < r.end && end > r.start);

  // 1. Chinese Person Name Anchors
  CHINESE_PERSON_ANCHOR_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CHINESE_PERSON_ANCHOR_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate && !PERSON_STOP_WORDS.has(candidate)) {
      // Find candidate position in full match
      const offsetInMatch = match[0].lastIndexOf(candidate);
      const startIdx = match.index + (offsetInMatch >= 0 ? offsetInMatch : 0);
      const endIdx = startIdx + candidate.length;

      if (!isCovered(startIdx, endIdx)) {
        coveredRanges.push({ start: startIdx, end: endIdx });
        entities.push({
          type: PiiEntityType.PERSON,
          text: candidate,
          startIdx,
          endIdx,
          confidence: 0.95,
          sourceStage: 'STAGE_1_ANCHOR',
        });
      }
    }
  }

  // 2. English Person Name Anchors
  ENGLISH_PERSON_ANCHOR_REGEX.lastIndex = 0;
  while ((match = ENGLISH_PERSON_ANCHOR_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate) {
      const offsetInMatch = match[0].lastIndexOf(candidate);
      const startIdx = match.index + (offsetInMatch >= 0 ? offsetInMatch : 0);
      const endIdx = startIdx + candidate.length;

      if (!isCovered(startIdx, endIdx)) {
        coveredRanges.push({ start: startIdx, end: endIdx });
        entities.push({
          type: PiiEntityType.PERSON_EN,
          text: candidate,
          startIdx,
          endIdx,
          confidence: 0.95,
          sourceStage: 'STAGE_1_ANCHOR',
        });
      }
    }
  }

  // 3. Chinese Address Anchors
  CHINESE_ADDRESS_ANCHOR_REGEX.lastIndex = 0;
  while ((match = CHINESE_ADDRESS_ANCHOR_REGEX.exec(text)) !== null) {
    const rawCandidate = match[1];
    if (rawCandidate) {
      const trimmed = rawCandidate.trim();
      // Address must be meaningful in length (at least 4 characters, e.g. "北京市朝阳区...")
      // and must not be a web URL or domain name
      if (
        trimmed.length >= 4 &&
        /[\u4e00-\u9fa5]/.test(trimmed) &&
        !/^(?:https?:\/\/|www\.)/i.test(trimmed) &&
        !/\.(?:com|cn|org|net|gov)/i.test(trimmed)
      ) {
        const offsetInMatch = match[0].indexOf(trimmed);
        const startIdx = match.index + (offsetInMatch >= 0 ? offsetInMatch : 0);
        const endIdx = startIdx + trimmed.length;

        if (!isCovered(startIdx, endIdx)) {
          coveredRanges.push({ start: startIdx, end: endIdx });
          entities.push({
            type: PiiEntityType.ADDRESS,
            text: trimmed,
            startIdx,
            endIdx,
            confidence: 0.92,
            sourceStage: 'STAGE_1_ANCHOR',
          });
        }
      }
    }
  }

  // 4. Policy Number Anchors
  POLICY_NUMBER_ANCHOR_REGEX.lastIndex = 0;
  while ((match = POLICY_NUMBER_ANCHOR_REGEX.exec(text)) !== null) {
    const candidate = match[1];
    if (candidate) {
      const offsetInMatch = match[0].lastIndexOf(candidate);
      const startIdx = match.index + (offsetInMatch >= 0 ? offsetInMatch : 0);
      const endIdx = startIdx + candidate.length;

      if (!isCovered(startIdx, endIdx)) {
        coveredRanges.push({ start: startIdx, end: endIdx });
        entities.push({
          type: PiiEntityType.CUSTOM,
          text: candidate,
          startIdx,
          endIdx,
          confidence: 0.96,
          sourceStage: 'STAGE_1_ANCHOR',
        });
      }
    }
  }

  return entities.sort((a, b) => a.startIdx - b.startIdx);
}
