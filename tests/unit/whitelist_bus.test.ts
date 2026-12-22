/**
 * Unit Tests for 3-Tier Cascade Whitelist Bus (WP-108.1 / RSK-02 / TC-203)
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { WhitelistBus } from '../../src/core/pii/whitelist/whitelist-bus.js';
import { PiiEntityType, type DetectedEntity } from '../../src/core/types/pii.js';

describe('WP-108.1 3-Tier Cascade Whitelist Bus', () => {
  let bus: WhitelistBus;

  beforeEach(() => {
    bus = new WhitelistBus();
  });

  it('TC-203: should exempt insurance product name "中国人寿国寿福终身寿险" (RSK-02)', () => {
    expect(bus.isExempt('中国人寿国寿福终身寿险')).toBe(true);
    expect(bus.isExempt('国寿福终身寿险')).toBe(true);
    expect(bus.isExempt('康宁终身重大疾病保险')).toBe(true);
    expect(bus.isExempt('华夏福')).toBe(true);
    expect(bus.isExempt('平安福终身寿险')).toBe(true);
  });

  it('should exempt public insurance carriers and authorities (Level 1 Builtin)', () => {
    expect(bus.isExempt('中国人寿保险股份有限公司')).toBe(true);
    expect(bus.isExempt('中国平安财产保险股份有限公司')).toBe(true);
    expect(bus.isExempt('国家税务总局')).toBe(true);
    expect(bus.isExempt('中国工商银行股份有限公司')).toBe(true);
  });

  it('should not exempt private customer names or private company names', () => {
    expect(bus.isExempt('张伟')).toBe(false);
    expect(bus.isExempt('李小明')).toBe(false);
    expect(bus.isExempt('北京恒远信泰科技有限公司')).toBe(false);
  });

  it('should support Level 2 Domain Whitelist loading from file or array', async () => {
    await bus.loadDomainWhitelist(['北京某某贸易商行', '特别专属测试险种']);

    expect(bus.isExempt('北京某某贸易商行')).toBe(true);
    expect(bus.isExempt('特别专属测试险种')).toBe(true);
  });

  it('should support Level 3 User Custom Whitelist with highest priority', async () => {
    expect(bus.isExempt('自定义豁免主体有限公司')).toBe(false);

    await bus.loadUserWhitelist(['自定义豁免主体有限公司']);
    expect(bus.isExempt('自定义豁免主体有限公司')).toBe(true);

    bus.clearUserWhitelist();
    expect(bus.isExempt('自定义豁免主体有限公司')).toBe(false);
  });

  it('should support regex patterns in user custom whitelist', () => {
    bus.addUserTerm('/^特别合规.+公司$/');

    expect(bus.isExempt('特别合规发展技术实业公司')).toBe(true);
    expect(bus.isExempt('普通外包公司')).toBe(false);
  });

  it('should filter an array of DetectedEntities and eliminate exempt entries', () => {
    const entities: DetectedEntity[] = [
      {
        type: PiiEntityType.ORG,
        text: '中国人寿保险股份有限公司',
        startIdx: 0,
        endIdx: 12,
        confidence: 0.99,
        sourceStage: 'STAGE_1_REGEX',
      },
      {
        type: PiiEntityType.PERSON,
        text: '张伟',
        startIdx: 15,
        endIdx: 17,
        confidence: 0.99,
        sourceStage: 'STAGE_1_ANCHOR',
      },
      {
        type: PiiEntityType.ORG,
        text: '国寿福终身寿险',
        startIdx: 20,
        endIdx: 27,
        confidence: 0.95,
        sourceStage: 'STAGE_1_ANCHOR',
      },
    ];

    const filtered = bus.filterEntities(entities);

    // Only '张伟' should remain, both insurance company and product name are exempt!
    expect(filtered).toHaveLength(1);
    expect(filtered[0]!.text).toBe('张伟');
    expect(filtered[0]!.type).toBe(PiiEntityType.PERSON);
  });
});
