/**
 * Unit Tests for Corporate Entity Semantic Role Labeling (SRL) Disambiguation (WP-108.2 / RSK-13 / TC-205)
 */

import { describe, it, expect } from 'vitest';
import {
  disambiguateCorporateEntities,
  detectSensitiveCorporateEntities,
} from '../../src/core/pii/srl/semantic-role-labeler.js';
import { PiiEntityType } from '../../src/core/types/pii.js';

describe('WP-108.2 Corporate Entity Semantic Role Labeling (SRL)', () => {
  it('TC-205: should exempt issuing carrier and mask private counterparty company', () => {
    const text =
      '保险单签署页：承保方：中国平安财产保险股份有限公司，投保单位：北京极光星云科技有限公司。';
    const decisions = disambiguateCorporateEntities(text);

    expect(decisions).toHaveLength(2);

    // 1. Issuer carrier: 中国平安财产保险股份有限公司 -> EXEMPT
    const carrier = decisions.find(
      (d) => d.entity.text === '中国平安财产保险股份有限公司'
    );
    expect(carrier).toBeDefined();
    expect(carrier!.isExempt).toBe(true);
    expect(carrier!.semanticRole).toBe('ISSUER_EXEMPT');
    expect(carrier!.entity.type).toBe(PiiEntityType.ORG);

    // 2. Client counterparty: 北京极光星云科技有限公司 -> SENSITIVE (MASK)
    const client = decisions.find(
      (d) => d.entity.text === '北京极光星云科技有限公司'
    );
    expect(client).toBeDefined();
    expect(client!.isExempt).toBe(false);
    expect(client!.semanticRole).toBe('COUNTERPARTY_SENSITIVE');
    expect(client!.entity.type).toBe(PiiEntityType.ORG);

    // Convenience filter should ONLY return the sensitive company
    const sensitive = detectSensitiveCorporateEntities(text);
    expect(sensitive).toHaveLength(1);
    expect(sensitive[0]!.text).toBe('北京极光星云科技有限公司');
  });

  it('should exempt issuers across diverse role slots (签发机构, 销售方, 出具方)', () => {
    const text1 = '增值税普通发票：销售方：中国人寿保险股份有限公司，开票人：李四。';
    const decisions1 = disambiguateCorporateEntities(text1);
    const carrier = decisions1.find((d) => d.entity.text === '中国人寿保险股份有限公司');
    expect(carrier).toBeDefined();
    expect(carrier!.isExempt).toBe(true);

    const text2 = '保全单据签发机构：中国人民财产保险股份有限公司分公司。';
    const decisions2 = disambiguateCorporateEntities(text2);
    expect(decisions2[0]!.isExempt).toBe(true);
  });

  it('should mark purchase counterparties as sensitive (购买方, 借款企业, 委托方)', () => {
    const text =
      '技术合作协议：委托方：上海长青数码科技有限公司，购买方：广州晨曦商贸有限公司。';
    const sensitive = detectSensitiveCorporateEntities(text);

    expect(sensitive).toHaveLength(2);
    expect(sensitive[0]!.text).toBe('上海长青数码科技有限公司');
    expect(sensitive[1]!.text).toBe('广州晨曦商贸有限公司');
  });
});
