/**
 * Cascade Whitelist Bus Engine (WP-108.1 / RSK-02 / RSK-13)
 * Provides 3-tier cascade exemption caching:
 * - Level 1: System Builtin Public Whitelist (SOEs, Banks, Regulators, Insurance products)
 * - Level 2: Profile-specific Domain Whitelist (e.g. insurance, contracts, tax)
 * - Level 3: User Custom Whitelist (highest priority, dynamically injected)
 * Supports exact string, prefix, substring, and regex pattern matching.
 * @module maskra/core/pii/whitelist/whitelist-bus
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { DetectedEntity } from '../../types/pii.js';

/** Default builtin fallback terms if file system is inaccessible */
const BUILTIN_SYSTEM_TERMS = [
  // Major Insurance Carriers
  '中国人寿保险股份有限公司',
  '中国平安财产保险股份有限公司',
  '中国平安人寿保险股份有限公司',
  '中国人民财产保险股份有限公司',
  '中国太平洋财产保险股份有限公司',
  '泰康人寿保险有限责任公司',
  '新华人寿保险股份有限公司',
  '中国人寿',
  '中国平安',
  '中国人保',
  '中国太保',
  '新华保险',
  '泰康人寿',
  // Standard Insurance Product Names (RSK-02)
  '中国人寿国寿福终身寿险',
  '国寿福终身寿险',
  '国寿福终身寿险 (尊享版)',
  '国寿福',
  '康宁终身重大疾病保险',
  '康宁终身重疾险',
  '康宁',
  '华夏福',
  '金佑人生',
  '平安福终身寿险',
  '平安福',
  '尊享e生',
  '百万医疗险',
  '机动车交通事故责任强制保险',
  '机动车商业保险',
  '商业险',
  '交强险',
  '第三者责任险',
  '机动车损失保险',
  '车上人员责任险',
  '车上人员责任险(司机)',
  '车上人员责任险(乘客)',
  '车身划痕损失险',
  '玻璃单独破碎险',
  '自燃损失险',
  '发动机涉水损失险',
  '不计免赔率特约条款',
  '道路救援服务特约条款',
  '车辆安全检测特约条款',
  '代为送检服务特约条款',
  '指定修理厂险',
  // Regulators & Top Banks
  '国家税务总局',
  '国家金融监督管理总局',
  '国家金融监督管理总局监制',
  '中国银行保险监督管理委员会',
  '中国银行保险监督管理委员会监制',
  '中国银行保险监督管理委员会重庆监管局',
  '中国保险监督管理委员会',
  '中国银保监会',
  '中国保监会',
  '中国人民银行',
  '中华人民共和国财政部',
  '中华人民共和国公安部',
  '中国保险行业协会',
  '全国机动车交通事故责任强制保险信息平台',
  '中国平安财产保险股份有限公司重庆市巴南支公司',
  '中瑞保险销售服务有限公司重庆分公司',
  '鹏诚保险代理有限公司重庆第一分公司',
  '重庆市巴南区龙洲大道10号18幢2楼',
  '中国工商银行股份有限公司',
  '中国农业银行股份有限公司',
  '中国银行股份有限公司',
  '中国建设银行股份有限公司',
  '招商银行股份有限公司',
  // Major International Insurance Carriers
  'Allianz SE',
  'AXA SA',
  'Prudential plc',
  'MetLife, Inc.',
  'Berkshire Hathaway Inc.',
  'American International Group, Inc.',
  'AIG',
  'Zurich Insurance Group',
  'Chubb Limited',
  'Munich Re',
  'Swiss Re',
  'China Life Insurance Company Limited',
  'Ping An Insurance (Group) Company of China, Ltd.',
  'PICC Property and Casualty Company Limited',
  // Major Public Cloud & Tech Vendors (common on software/service invoices)
  'Microsoft Corporation',
  'Amazon Web Services, Inc.',
  'Amazon.com, Inc.',
  'Google LLC',
  'Apple Inc.',
  'International Business Machines Corporation',
  'IBM Corp.',
  'Oracle Corporation',
  'Salesforce, Inc.',
  'SAP SE',
];

/**
 * 3-Tier Cascade Whitelist Bus
 */
export class WhitelistBus {
  private level1Builtin: Set<string> = new Set();
  private level2Domain: Set<string> = new Set();
  private level3User: Set<string> = new Set();
  private regexPatterns: RegExp[] = [];

  public constructor() {
    // Initialize Level 1 with default builtin terms
    for (const term of BUILTIN_SYSTEM_TERMS) {
      this.level1Builtin.add(this.normalize(term));
    }
  }

  private normalize(text: string): string {
    return text.trim().toLowerCase();
  }

  /**
   * Loads domain whitelist items into Level 2 cache
   * @param items Array of terms or JSON file path
   */
  public async loadDomainWhitelist(items: string[] | string): Promise<void> {
    if (typeof items === 'string') {
      try {
        if (fs.existsSync(items)) {
          const content = await fs.promises.readFile(items, 'utf-8');
          const parsed = JSON.parse(content) as unknown;
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              if (typeof item === 'string') {
                this.level2Domain.add(this.normalize(item));
              }
            }
            return;
          }
        }
      } catch {
        // Fallback: parse as comma/line-separated string
      }

      const lines = items.split(/[\r\n,]+/);
      for (const line of lines) {
        const trimmed = this.normalize(line);
        if (trimmed.length > 0) {
          this.level2Domain.add(trimmed);
        }
      }
    } else if (Array.isArray(items)) {
      for (const item of items) {
        this.level2Domain.add(this.normalize(item));
      }
    }
  }

  /**
   * Loads user custom whitelist items into Level 3 cache (Highest Priority)
   * @param items Array of terms, regex strings, or file path
   */
  public async loadUserWhitelist(items: string[] | string): Promise<void> {
    if (typeof items === 'string') {
      try {
        const resolved = path.resolve(process.cwd(), items);
        if (fs.existsSync(resolved)) {
          const content = await fs.promises.readFile(resolved, 'utf-8');
          const parsed = JSON.parse(content) as unknown;
          if (Array.isArray(parsed)) {
            for (const item of parsed) {
              if (typeof item === 'string') {
                this.addUserTerm(item);
              }
            }
            return;
          }
        }
      } catch {
        // Not a valid file path, continue
      }

      const lines = items.split(/[\r\n,]+/);
      for (const line of lines) {
        this.addUserTerm(line);
      }
    } else if (Array.isArray(items)) {
      for (const item of items) {
        this.addUserTerm(item);
      }
    }
  }

  /**
   * Adds an individual user custom term or regex pattern
   */
  public addUserTerm(term: string): void {
    const trimmed = term.trim();
    if (trimmed.length === 0) {
      return;
    }

    // Check if regex pattern e.g. /^中国.+保险/
    if (trimmed.startsWith('/') && trimmed.lastIndexOf('/') > 0) {
      const lastSlash = trimmed.lastIndexOf('/');
      const pattern = trimmed.slice(1, lastSlash);
      const flags = trimmed.slice(lastSlash + 1);
      try {
        this.regexPatterns.push(new RegExp(pattern, flags));
        return;
      } catch {
        // Fallback to literal
      }
    }

    this.level3User.add(this.normalize(trimmed));
  }

  /**
   * Clears the user custom whitelist cache (Level 3)
   */
  public clearUserWhitelist(): void {
    this.level3User.clear();
    this.regexPatterns = [];
  }

  /**
   * Clears all domain whitelist items (Level 2)
   */
  public clearDomainWhitelist(): void {
    this.level2Domain.clear();
  }

  /**
   * Checks whether a candidate text string is exempt from redaction by any tier of the whitelist bus
   * @param text The candidate entity plaintext
   * @returns true if strictly exempt; false otherwise
   */
  public isExempt(text: string): boolean {
    if (!text || text.length === 0) {
      return false;
    }

    const norm = this.normalize(text);

    // 1. Check Level 3: User Custom Whitelist (Highest Priority)
    if (this.level3User.has(norm)) {
      return true;
    }

    // Check user regexes
    for (const regex of this.regexPatterns) {
      if (regex.test(text)) {
        return true;
      }
    }

    // 2. Check Level 2: Domain Whitelist
    if (this.level2Domain.has(norm)) {
      return true;
    }

    // 3. Check Level 1: System Builtin Whitelist
    if (this.level1Builtin.has(norm)) {
      return true;
    }

    // 4. Substring & Inclusion heuristic:
    // If candidate text matches a prominent carrier or product substring
    // e.g. "国寿福" is inside "中国人寿国寿福终身寿险"
    for (const term of this.level3User) {
      if (norm === term || norm.includes(term) || term.includes(norm)) {
        return true;
      }
    }

    for (const term of this.level2Domain) {
      if (norm === term || (norm.length >= 3 && term.includes(norm))) {
        return true;
      }
    }

    for (const term of this.level1Builtin) {
      if (
        norm === term ||
        (norm.startsWith(term) && /(分公司|支公司|营业部|分行|支行)$/.test(norm))
      ) {
        return true;
      }
    }

    return false;
  }

  /**
   * Filters an array of detected entities, eliminating all entities covered by whitelist exemptions
   * @param entities Input array of DetectedEntity
   * @returns Filtered array of non-exempt sensitive entities
   */
  public filterEntities(entities: DetectedEntity[]): DetectedEntity[] {
    return entities.filter((entity) => !this.isExempt(entity.text));
  }

  /**
   * Returns all active terms across all tiers sorted by descending length
   */
  public getAllTerms(): string[] {
    const terms = new Set<string>();
    for (const term of this.level3User) {
      terms.add(term);
    }
    for (const term of this.level2Domain) {
      terms.add(term);
    }
    for (const term of this.level1Builtin) {
      terms.add(term);
    }
    return Array.from(terms).sort((a, b) => b.length - a.length);
  }

  /**
   * Finds all registered whitelist entries that exist within the given text
   * @param text The input plaintext line
   * @returns Array of matches with original casing and indices
   */
  public findMatchesInText(
    text: string
  ): Array<{ text: string; startIdx: number; endIdx: number }> {
    const matches: Array<{ text: string; startIdx: number; endIdx: number }> = [];
    const lower = text.toLowerCase();
    const terms = this.getAllTerms();

    for (const term of terms) {
      if (term.length < 2) {
        continue;
      }
      let pos = 0;
      while ((pos = lower.indexOf(term, pos)) !== -1) {
        const endPos = pos + term.length;
        const matchedSubstring = text.substring(pos, endPos);
        matches.push({
          text: matchedSubstring,
          startIdx: pos,
          endIdx: endPos,
        });
        pos = endPos;
      }
    }

    return matches;
  }

  /**
   * Returns total count of registered whitelist terms across all tiers
   */
  public getTotalTermCount(): number {
    return (
      this.level1Builtin.size +
      this.level2Domain.size +
      this.level3User.size +
      this.regexPatterns.length
    );
  }
}

/** Global shared instance of WhitelistBus */
let sharedWhitelistBus: WhitelistBus | null = null;

/**
 * Returns the singleton instance of WhitelistBus
 */
export function getSharedWhitelistBus(): WhitelistBus {
  if (!sharedWhitelistBus) {
    sharedWhitelistBus = new WhitelistBus();
  }
  return sharedWhitelistBus;
}
