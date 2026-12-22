/**
 * Insurance Policy Redaction Quality Tuning & Dilemma Resolution Battery
 * Validates fixes for DEC-12 / RSK-16:
 * - Dilemma 1: Chinese legal/road terms vs double-character personal names
 * - Dilemma 2: Policy exclusion clause hospitals vs corporate ORG masking
 * - Dilemma 3: Vehicle quasi-PII profile activation and override
 * - Dilemma 4: National regulators, branch office address, territorial sales clause, and URL
 * @module tests/unit/policy_redaction_tuning.test
 */

import { describe, it, expect } from 'vitest';
import { BertNerDetector } from '../../src/core/pii/ner/bert-ner.js';
import { disambiguateCorporateEntities } from '../../src/core/pii/srl/semantic-role-labeler.js';
import { detectAddressesViaTrie } from '../../src/core/pii/gazetteers/trie-service.js';
import { MaskraPipeline } from '../../src/core/pipeline/maskra-pipeline.js';
import { PiiEntityType } from '../../src/core/types/pii.js';
import type { IOcrEngine, OcrResult } from '../../src/core/types/ocr.js';
import type { IMaskRenderer } from '../../src/core/types/pii.js';

describe('DEC-12 / RSK-16 Real Insurance Policy Quality Tuning Battery', () => {
  describe('Dilemma 1: Generic Words False Positive Suppression vs Real Names', () => {
    const detector = new BertNerDetector();

    it('should NOT misclassify insurance and traffic terms as PERSON', () => {
      const terms = [
        '司机',
        '终止',
        '高架',
        '高速',
        '连带',
        '关系',
        '盖章',
        '连续',
        '安排',
        '国境内',
        '温馨',
        '方案名',
        '公司名',
      ];

      for (const term of terms) {
        const entities = detector.detectTextSync(`保单特别约定条款包含：${term}，请仔细阅读。`);
        const personMatch = entities.find((e) => e.type === PiiEntityType.PERSON && e.text === term);
        expect(personMatch).toBeUndefined();
      }
    });

    it('should accurately detect real Chinese policyholder and agent names', () => {
      const testCases = [
        { text: '车主及被保险人姓名：陈祥，具有完全民事行为能力。', expected: '陈祥' },
        { text: '经办业务员：高磊，工号：P009182。', expected: '高磊' },
        { text: '出单经办人：李仪，联系电话：13800138000。', expected: '李仪' },
      ];

      for (const tc of testCases) {
        const entities = detector.detectTextSync(tc.text);
        const personMatch = entities.find(
          (e) => e.type === PiiEntityType.PERSON && e.text === tc.expected
        );
        expect(personMatch).toBeDefined();
        expect(personMatch!.text).toBe(tc.expected);
      }
    });
  });

  describe('Dilemma 2: Contract Clause Excluded Hospital List Exemption', () => {
    it('should exempt excluded hospitals listed in special agreement clauses from redaction', () => {
      const clauseText =
        '释义及特别约定：以下非指定医疗机构所发生的医疗费用不属于本保单赔付范围：平谷区中医医院、赤峰市喀喇沁旗蒙医中医医院、三门峡市陕州区人民医院。';

      const srlResults = disambiguateCorporateEntities(clauseText);
      const pinggu = srlResults.find((r) => r.entity.text.includes('平谷区中医医院'));
      const chifeng = srlResults.find((r) => r.entity.text.includes('赤峰市喀喇沁旗蒙医中医医院'));
      const sanmenxia = srlResults.find((r) => r.entity.text.includes('三门峡市陕州区人民医院'));

      expect(pinggu).toBeDefined();
      expect(pinggu!.isExempt).toBe(true);
      expect(chifeng).toBeDefined();
      expect(chifeng!.isExempt).toBe(true);
      expect(sanmenxia).toBeDefined();
      expect(sanmenxia!.isExempt).toBe(true);
    });
  });

  describe('Dilemma 3: Vehicle Quasi-PII Profile Activation and Override', () => {
    const mockOcrEngine: IOcrEngine = {
      init: async () => {},
      recognize: async () =>
        ({
          text: '投保车辆号牌：渝A-CX873，车架号：LHGCP264498013448，车主：陈祥。',
          lines: [
            {
              text: '投保车辆号牌：渝A-CX873，车架号：LHGCP264498013448，车主：陈祥。',
              confidence: 0.99,
              box: { x: 10, y: 10, width: 600, height: 30 },
              polygon: [
                { x: 10, y: 10 },
                { x: 610, y: 10 },
                { x: 610, y: 40 },
                { x: 10, y: 40 },
              ],
            },
          ],
          imageWidth: 800,
          imageHeight: 200,
        } as OcrResult),
      dispose: async () => {},
    };

    const mockRenderer: IMaskRenderer = {
      render: async () => Buffer.from('mock_rendered'),
    };

    it('should automatically mask license plate and VIN under insurance_policy profile', async () => {
      const pipeline = new MaskraPipeline({
        ocrEngine: mockOcrEngine,
        renderer: mockRenderer,
      });
      await pipeline.init();

      const output = await pipeline.redact(Buffer.from('fake_buf'), {
        profile: 'insurance_policy',
      });

      expect(output.auditRecord).toBeDefined();
      const entityTypes = output.auditRecord!.entities.map((e) => e.type);
      expect(entityTypes).toContain(PiiEntityType.PERSON);
      expect(entityTypes).toContain(PiiEntityType.CUSTOM);

      await pipeline.dispose();
    });

    it('should respect maskVehicleId: false to retain vehicle IDs when requested', async () => {
      const pipeline = new MaskraPipeline({
        ocrEngine: mockOcrEngine,
        renderer: mockRenderer,
      });
      await pipeline.init();

      const output = await pipeline.redact(Buffer.from('fake_buf'), {
        profile: 'insurance_policy',
        maskVehicleId: false,
      });

      expect(output.auditRecord).toBeDefined();
      const entityTypes = output.auditRecord!.entities.map((e) => e.type);
      expect(entityTypes).toContain(PiiEntityType.PERSON);
      expect(entityTypes).not.toContain(PiiEntityType.CUSTOM);

      await pipeline.dispose();
    });
  });

  describe('Dilemma 4: National Regulators, Branch Address, Sales Restriction & URL', () => {
    it('should NOT fragment CBIRC supervision title into standalone 中国银行', () => {
      const text = '中国银行保险监督管理委员会监制';
      const detector = new BertNerDetector();
      const entities = detector.detectTextSync(text);
      const bankEntity = entities.find((e) => e.text === '中国银行');
      expect(bankEntity).toBeUndefined();
    });

    it('should exempt corporate branch registered address in signature block', () => {
      const text = '机构地址: 重庆市巴南区龙洲大道10号18幢2楼';
      const srlResults = disambiguateCorporateEntities(text);
      const branchAddress = srlResults.find(
        (r) => r.entity.type === PiiEntityType.ADDRESS && r.entity.text.includes('重庆市巴南区')
      );
      expect(branchAddress).toBeDefined();
      expect(branchAddress!.isExempt).toBe(true);
    });

    it('should NOT detect sales restriction clause as residential address', () => {
      const text = '本保单限在重庆市销售，其他地区无效。';
      const addressEntities = detectAddressesViaTrie(text);
      const chongqingMatch = addressEntities.find((e) => e.text.includes('重庆市销售'));
      expect(chongqingMatch).toBeUndefined();
    });

    it('should NOT detect official website URL as residential address', () => {
      const text = '请登录平安保险官方网站: http://property.pingan.com/ 进行保单验真。';
      const addressEntities = detectAddressesViaTrie(text);
      const pinganMatch = addressEntities.find((e) => e.text.includes('pingan'));
      expect(pinganMatch).toBeUndefined();
    });
  });
});
