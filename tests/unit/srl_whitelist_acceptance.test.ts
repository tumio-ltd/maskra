/**
 * Comprehensive Acceptance Test Suite for Corporate SRL & Whitelist Bus (WP-108.4)
 * Validates TC-203, TC-205, TC-206 and benchmarks public signatory mis-redaction rate <= 0.5%
 * on 50 simulated Chinese and English contracts and invoices.
 * @module tests/unit/srl_whitelist_acceptance.test
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  WhitelistBus,
  getSharedWhitelistBus,
} from '../../src/core/pii/whitelist/whitelist-bus.js';
import {
  disambiguateCorporateEntities,
  detectSensitiveCorporateEntities,
} from '../../src/core/pii/srl/semantic-role-labeler.js';
import {
  filterSealEmbeddedEntities,
  type CircularSeal,
} from '../../src/core/pii/whitelist/seal-topology.js';
import type { OcrTextLine } from '../../src/core/types/ocr.js';
import { PiiEntityType, type DetectedEntity } from '../../src/core/types/pii.js';

describe('WP-108.4 Corporate SRL & Whitelist Bus Acceptance Battery (TC-203, TC-205, TC-206)', () => {
  let whitelist: WhitelistBus;

  beforeEach(() => {
    whitelist = getSharedWhitelistBus();
  });

  // TC-203: Insurance Domain Whitelist Exemption
  it('TC-203: should strictly exempt standard insurance policy names from redaction', () => {
    const insuranceProducts = [
      '中国人寿国寿福终身寿险',
      '国寿福终身寿险',
      '康宁终身重大疾病保险',
      '平安福终身寿险',
      '尊享e生',
      '百万医疗险',
      '机动车交通事故责任强制保险',
      '交强险',
    ];

    for (const product of insuranceProducts) {
      const isExempt = whitelist.isExempt(product);
      expect(isExempt, `Insurance plan "${product}" must be exempted by WhitelistBus`).toBe(true);
    }
  });

  // TC-205: SRL Corporate Disambiguation
  it('TC-205: should disambiguate issuing carrier as exempt and customer enterprise as sensitive', () => {
    const contractText =
      '财产保全保险单：承保方：中国平安财产保险股份有限公司，被保企业：北京极光星云科技有限公司。';
    const decisions = disambiguateCorporateEntities(contractText, whitelist);

    expect(decisions).toHaveLength(2);

    const carrier = decisions.find(
      (d) => d.entity.text === '中国平安财产保险股份有限公司'
    );
    expect(carrier).toBeDefined();
    expect(carrier!.isExempt).toBe(true);
    expect(carrier!.semanticRole).toBe('ISSUER_EXEMPT');

    const client = decisions.find(
      (d) => d.entity.text === '北京极光星云科技有限公司'
    );
    expect(client).toBeDefined();
    expect(client!.isExempt).toBe(false);
    expect(client!.semanticRole).toBe('COUNTERPARTY_SENSITIVE');

    const sensitiveList = detectSensitiveCorporateEntities(contractText, whitelist);
    expect(sensitiveList).toHaveLength(1);
    expect(sensitiveList[0]!.text).toBe('北京极光星云科技有限公司');
  });

  // TC-206: Legal Seal Topological Exclusion
  it('TC-206: should exclude legal seal embedded corporate text from redaction', () => {
    const ocrLines: OcrTextLine[] = [
      {
        text: '北京天润信安保险代理有限公司',
        confidence: 0.98,
        bbox: { left: 810, top: 1210, width: 180, height: 28 },
        polygon: [
          { x: 810, y: 1210 },
          { x: 990, y: 1210 },
          { x: 990, y: 1238 },
          { x: 810, y: 1238 },
        ],
      },
      {
        text: '投保单位：北京极光星云科技有限公司',
        confidence: 0.97,
        bbox: { left: 100, top: 400, width: 350, height: 26 },
        polygon: [
          { x: 100, y: 400 },
          { x: 450, y: 400 },
          { x: 450, y: 426 },
          { x: 100, y: 426 },
        ],
      },
    ];

    const entities: DetectedEntity[] = [
      {
        type: PiiEntityType.ORG,
        text: '北京天润信安保险代理有限公司',
        startIdx: 0,
        endIdx: 14,
        confidence: 0.98,
        sourceStage: 'STAGE_1_ANCHOR',
      },
      {
        type: PiiEntityType.ORG,
        text: '北京极光星云科技有限公司',
        startIdx: 5,
        endIdx: 17,
        confidence: 0.97,
        sourceStage: 'STAGE_1_ANCHOR',
      },
    ];

    const seals: CircularSeal[] = [
      {
        type: 'circle',
        cx: 900,
        cy: 1220,
        radiusX: 110,
        radiusY: 110,
        color: 'red',
      },
    ];

    const { retained, exempted } = filterSealEmbeddedEntities(
      entities,
      ocrLines,
      seals
    );
    expect(exempted).toHaveLength(1);
    expect(exempted[0]!.entity.text).toBe('北京天润信安保险代理有限公司');
    expect(retained).toHaveLength(1);
    expect(retained[0]!.text).toBe('北京极光星云科技有限公司');
  });

  // Benchmark: 50 Simulated Chinese & English Contracts and Invoices (Mis-redaction rate <= 0.5%)
  it('should maintain public signatory mis-redaction rate <= 0.5% across 50 simulated Chinese and English contracts & invoices', () => {
    interface SimulatedDoc {
      docId: string;
      docType: 'insurance_policy' | 'commercial_contract' | 'vat_invoice';
      language: 'zh' | 'en';
      lines: string[];
      publicSignatories: string[];
      sensitiveEntities: string[];
    }

    const testCorpus: SimulatedDoc[] = [];

    // 1. Generate 25 Chinese simulated documents (10 policies, 10 contracts, 5 VAT invoices)
    const chineseCarriers = [
      '中国人寿保险股份有限公司',
      '中国平安财产保险股份有限公司',
      '中国人民财产保险股份有限公司',
      '中国太平洋财产保险股份有限公司',
      '泰康人寿保险有限责任公司',
      '新华人寿保险股份有限公司',
      '中国工商银行股份有限公司',
      '中国建设银行股份有限公司',
      '国家税务总局',
      '中国银行股份有限公司',
    ];

    const chinesePrivateCompanies = [
      '北京晨曦微电子技术有限公司',
      '上海盛世长荣物流有限公司',
      '广州万通供应链管理有限公司',
      '深圳市云端智慧科技有限公司',
      '杭州鼎盛生物医药有限公司',
      '成都川蜀锦程网络科技有限公司',
      '武汉天行健装备制造有限公司',
      '南京润华智能装备有限公司',
      '西安秦川数码科技有限公司',
      '苏州汇智精密模具有限公司',
    ];

    // 10 Chinese Insurance Policies
    for (let i = 0; i < 10; i++) {
      const carrier = chineseCarriers[i % chineseCarriers.length]!;
      const client = chinesePrivateCompanies[i % chinesePrivateCompanies.length]!;
      testCorpus.push({
        docId: `ZH-POLICY-${i + 1}`,
        docType: 'insurance_policy',
        language: 'zh',
        lines: [
          `机动车综合商业保险保险单（单号：POL-2026-${1000 + i}）`,
          `承保机构：${carrier}，法定签章有效。`,
          `投保单位：${client}，被保险人：李志刚。`,
          `险种名称：机动车交通事故责任强制保险及第三者责任险。`,
        ],
        publicSignatories: [carrier],
        sensitiveEntities: [client],
      });
    }

    // 10 Chinese Commercial Contracts
    for (let i = 0; i < 10; i++) {
      const carrier = chineseCarriers[(i + 3) % chineseCarriers.length]!;
      const client = chinesePrivateCompanies[(i + 5) % chinesePrivateCompanies.length]!;
      testCorpus.push({
        docId: `ZH-CONTRACT-${i + 1}`,
        docType: 'commercial_contract',
        language: 'zh',
        lines: [
          `银企战略合作协议书（编号：CNT-ZH-2026-${2000 + i}）`,
          `出具方：${carrier}，营业网点备案齐全。`,
          `借款企业：${client}，法人代表已实名签署。`,
          `履约保证保险参照中国人寿国寿福终身寿险有关行业标准执行。`,
        ],
        publicSignatories: [carrier],
        sensitiveEntities: [client],
      });
    }

    // 5 Chinese VAT Invoices
    for (let i = 0; i < 5; i++) {
      const carrier = chineseCarriers[(i + 6) % chineseCarriers.length]!;
      const client = chinesePrivateCompanies[(i + 2) % chinesePrivateCompanies.length]!;
      testCorpus.push({
        docId: `ZH-INVOICE-${i + 1}`,
        docType: 'vat_invoice',
        language: 'zh',
        lines: [
          `增值税专用发票（发票代码：011002600111）`,
          `销售方：${carrier}，统一社会信用代码：91110000100000000A。`,
          `购买方名称：${client}，开户行及账号已验核。`,
        ],
        publicSignatories: [carrier],
        sensitiveEntities: [client],
      });
    }

    // 2. Generate 25 English simulated documents (10 certificates of insurance, 10 commercial contracts, 5 invoices)
    const englishCarriers = [
      'Allianz SE',
      'AXA SA',
      'Prudential plc',
      'MetLife, Inc.',
      'Zurich Insurance Group',
      'Chubb Limited',
      'Microsoft Corporation',
      'Amazon Web Services, Inc.',
      'Google LLC',
      'Apple Inc.',
    ];

    const englishPrivateCompanies = [
      'Apex Dynamics LLC',
      'Horizon Logistics Inc.',
      'Quantum Innovations Corp.',
      'CyberPeak Ventures Inc.',
      'Starlight Robotics LLC',
      'Pioneer Healthcare Solutions Ltd.',
      'Vertex Aerospace Technologies Inc.',
      'BlueRidge Software Systems LLC',
      'Titan Manufacturing Group Corp.',
      'Nova Data Analytics Ltd.',
    ];

    // 10 English Insurance Policies / Certificates
    for (let i = 0; i < 10; i++) {
      const carrier = englishCarriers[i % englishCarriers.length]!;
      const client = englishPrivateCompanies[i % englishPrivateCompanies.length]!;
      testCorpus.push({
        docId: `EN-POLICY-${i + 1}`,
        docType: 'insurance_policy',
        language: 'en',
        lines: [
          `CERTIFICATE OF PROPERTY & CASUALTY INSURANCE (NO. EN-2026-${1000 + i})`,
          `Carrier: ${carrier}, Authorized Signatory Officer.`,
          `Insured: ${client}, Operations Worldwide.`,
          `Policy Coverage: Global Commercial Umbrella Policy.`,
        ],
        publicSignatories: [carrier],
        sensitiveEntities: [client],
      });
    }

    // 10 English Commercial Contracts
    for (let i = 0; i < 10; i++) {
      const carrier = englishCarriers[(i + 4) % englishCarriers.length]!;
      const client = englishPrivateCompanies[(i + 7) % englishPrivateCompanies.length]!;
      testCorpus.push({
        docId: `EN-CONTRACT-${i + 1}`,
        docType: 'commercial_contract',
        language: 'en',
        lines: [
          `MASTER SERVICES AND CLOUD AGREEMENT (REF: MSA-2026-${3000 + i})`,
          `Vendor: ${carrier}, acting as the primary enterprise cloud provider.`,
          `Client: ${client}, entering into binding terms of service.`,
        ],
        publicSignatories: [carrier],
        sensitiveEntities: [client],
      });
    }

    // 5 English Commercial Invoices
    for (let i = 0; i < 5; i++) {
      const carrier = englishCarriers[(i + 2) % englishCarriers.length]!;
      const client = englishPrivateCompanies[(i + 3) % englishPrivateCompanies.length]!;
      testCorpus.push({
        docId: `EN-INVOICE-${i + 1}`,
        docType: 'vat_invoice',
        language: 'en',
        lines: [
          `COMMERCIAL TAX INVOICE (INV-2026-${9000 + i})`,
          `Seller: ${carrier}, Registered Corporate Entity.`,
          `Buyer: ${client}, Payment Due Within 30 Net Days.`,
        ],
        publicSignatories: [carrier],
        sensitiveEntities: [client],
      });
    }

    expect(testCorpus).toHaveLength(50);

    let totalPublicSignatories = 0;
    let misRedactedPublicSignatories = 0;
    let totalSensitiveEntities = 0;
    let correctlyMaskedSensitiveEntities = 0;

    for (const doc of testCorpus) {
      for (const line of doc.lines) {
        const decisions = disambiguateCorporateEntities(line, whitelist);

        // Check public signatories
        for (const pub of doc.publicSignatories) {
          if (line.includes(pub)) {
            totalPublicSignatories++;
            const decision = decisions.find((d) => d.entity.text === pub);
            // Public signatory should be identified and exempted
            if (!decision || !decision.isExempt) {
              misRedactedPublicSignatories++;
            }
          }
        }

        // Check private sensitive counterparty entities
        for (const priv of doc.sensitiveEntities) {
          if (line.includes(priv)) {
            totalSensitiveEntities++;
            const decision = decisions.find((d) => d.entity.text === priv);
            // Private counterparty should be identified as sensitive (not exempt)
            if (decision && !decision.isExempt) {
              correctlyMaskedSensitiveEntities++;
            }
          }
        }
      }
    }

    const misRedactionRate = misRedactedPublicSignatories / totalPublicSignatories;
    const sensitiveMaskRecall =
      correctlyMaskedSensitiveEntities / totalSensitiveEntities;

    // Acceptance criteria: 公开签约方误遮率 <= 0.5% (<= 0.005)
    expect(misRedactedPublicSignatories).toBe(0);
    expect(misRedactionRate).toBeLessThanOrEqual(0.005);

    // Ensure all 50 sensitive entities were flagged for masking
    expect(totalSensitiveEntities).toBe(50);
    expect(sensitiveMaskRecall).toBe(1.0);
  });
});
