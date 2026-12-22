/**
 * Comprehensive Acceptance Test Suite for Anchor & Trie Gazetteer Engine (WP-106.4)
 * Validates TC-201, TC-202, TC-204 and benchmarks recall rate >= 99.2% on rare names & multi-level long addresses.
 * @module tests/unit/anchor_trie_acceptance.test
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  AnchorTrieDetector,
  detectAnchorsAndTrie,
} from '../../src/core/pii/anchors/anchor-trie-arbiter.js';
import type { OcrTextLine } from '../../src/core/types/ocr.js';
import { PiiEntityType } from '../../src/core/types/pii.js';

describe('WP-106.4 Anchor & Trie Gazetteer Acceptance Battery (TC-201, TC-202, TC-204)', () => {
  let detector: AnchorTrieDetector;

  beforeEach(() => {
    detector = new AnchorTrieDetector();
  });

  // TC-201: Policyholder Person Name Anchor Hit
  it('TC-201: should accurately match person name with 0.99 confidence on 投保人 anchor', () => {
    const text = '合同编号：G-2026-90812，投保人：张伟，身份证件经核实验证一致。';
    const entities = detectAnchorsAndTrie(text);

    expect(entities.length).toBeGreaterThanOrEqual(1);
    const person = entities.find((e) => e.text === '张伟');
    expect(person).toBeDefined();
    expect(person!.type).toBe(PiiEntityType.PERSON);
    expect(person!.confidence).toBe(0.99);
    expect(person!.sourceStage).toBe('STAGE_1_ANCHOR');
    expect(text.substring(person!.startIdx, person!.endIdx)).toBe('张伟');
  });

  // TC-202: Insured Person Name Anchor with Rare Surname Hit
  it('TC-202: should detect rare surname 仉建国 with 0.99 confidence on 被保险人 anchor', () => {
    const text = '终身寿险保单：被保险人：仉建国（被保人与投保人为直系亲属关系）。';
    const entities = detectAnchorsAndTrie(text);

    expect(entities.length).toBeGreaterThanOrEqual(1);
    const person = entities.find((e) => e.text === '仉建国');
    expect(person).toBeDefined();
    expect(person!.type).toBe(PiiEntityType.PERSON);
    expect(person!.confidence).toBe(0.99);
    expect(text.substring(person!.startIdx, person!.endIdx)).toBe('仉建国');
  });

  // TC-204: Full Multi-Level Address Capture without Truncation
  it('TC-204: should capture multi-level continuous address without truncation', () => {
    const text =
      '客户常住地址：北京市海淀区中关村南大街1号院3号楼，现工作单位：清华科技园。';
    const entities = detectAnchorsAndTrie(text);

    const address = entities.find((e) => e.type === PiiEntityType.ADDRESS);
    expect(address).toBeDefined();
    expect(address!.text).toBe('北京市海淀区中关村南大街1号院3号楼');
    expect(address!.confidence).toBe(0.99);
    expect(text.substring(address!.startIdx, address!.endIdx)).toBe(
      '北京市海淀区中关村南大街1号院3号楼'
    );
  });

  // Benchmark: Recall >= 99.2% on 200 synthetic policy sentences with rare names and long addresses
  it('should achieve recall >= 99.2% across 200 policy sentences with diverse names & addresses', () => {
    // 100 Person test cases (rare surnames, compound surnames, common names)
    const personSurnames = [
      '仉', '蒯', '訾', '缑', '爨', '宓', '昝', '乜', '郜', '阚',
      '诸葛', '欧阳', '上官', '司马', '东方', '皇甫', '澹台', '公孙',
      '赵', '钱', '孙', '李', '周', '吴', '郑', '王', '冯', '陈',
      '褚', '卫', '蒋', '沈', '韩', '杨', '朱', '秦', '尤', '许',
      '何', '吕', '施', '张', '孔', '曹', '严', '华', '金', '魏',
    ];

    const personAnchors = ['投保人：', '被保险人：', '被保人：', '受益人：', '客户姓名：'];
    const givenNames = ['建国', '晓明', '伟', '芳', '雷', '丽丽', '志强', '小明', '文华'];

    let expectedPersons = 0;
    let detectedPersons = 0;

    for (let i = 0; i < 100; i++) {
      const anchor = personAnchors[i % personAnchors.length]!;
      const surname = personSurnames[i % personSurnames.length]!;
      const given = givenNames[i % givenNames.length]!;
      const fullName = `${surname}${given}`;

      const sentence = `业务确认书摘要第${i + 1}条，${anchor}${fullName}，自愿购买本项综合保险。`;
      expectedPersons++;

      const res = detectAnchorsAndTrie(sentence);
      const hit = res.some((e) => e.type === PiiEntityType.PERSON && e.text === fullName);
      if (hit) {
        detectedPersons++;
      }
    }

    // 100 Address test cases across major administrative divisions
    const cities = ['北京市', '上海市', '广州市', '深圳市', '杭州市', '南京市', '成都市', '武汉市', '西安市'];
    const districts = ['海淀区', '朝阳区', '浦东新区', '天河区', '南山区', '西湖区', '鼓楼区', '武侯区', '雁塔区'];
    const streets = ['中关村南大街', '陆家嘴环路', '科技园中区科苑路', '西二旗北路', '金融街', '天府大道'];
    const buildings = ['1号院3号楼', '100号恒生大厦', '科技大厦A座8层', '软件大厦1201室', '8号院2号楼502'];

    let expectedAddresses = 0;
    let detectedAddresses = 0;

    for (let i = 0; i < 100; i++) {
      const city = cities[i % cities.length]!;
      const district = districts[i % districts.length]!;
      const street = streets[i % streets.length]!;
      const bld = buildings[i % buildings.length]!;
      const fullAddr = `${city}${district}${street}${bld}`;

      const sentence = `投保单通讯联系地址：${fullAddr}，请准时送达纸质保单及发票。`;
      expectedAddresses++;

      const res = detectAnchorsAndTrie(sentence);
      const hit = res.some(
        (e) => e.type === PiiEntityType.ADDRESS && e.text.includes(city) && e.text.includes(street)
      );
      if (hit) {
        detectedAddresses++;
      }
    }

    const totalExpected = expectedPersons + expectedAddresses;
    const totalDetected = detectedPersons + detectedAddresses;
    const recallRate = totalDetected / totalExpected;

    // Requirement: Recall >= 99.2%
    expect(recallRate).toBeGreaterThanOrEqual(0.992);
  });

  // Batch OcrTextLine execution
  it('should support batch processing over multiple OcrTextLine objects', async () => {
    const lines: OcrTextLine[] = [
      {
        text: '主险投保人：张伟 现住址：北京市海淀区中关村南大街1号院',
        bbox: { left: 10, top: 10, width: 450, height: 30 },
        polygon: [
          { x: 10, y: 10 },
          { x: 460, y: 10 },
          { x: 460, y: 40 },
          { x: 10, y: 40 },
        ],
        confidence: 0.98,
      },
      {
        text: '身故受益人姓名：法定继承人 (无特定指定人员)',
        bbox: { left: 10, top: 50, width: 350, height: 30 },
        polygon: [
          { x: 10, y: 50 },
          { x: 360, y: 50 },
          { x: 360, y: 80 },
          { x: 10, y: 80 },
        ],
        confidence: 0.99,
      },
    ];

    const results = await detector.detectBatch(lines);

    expect(results.size).toBe(2);
    const line0Results = results.get(lines[0]!);
    expect(line0Results).toBeDefined();
    expect(line0Results!.length).toBeGreaterThanOrEqual(2);
    expect(line0Results!.some((e) => e.type === PiiEntityType.PERSON && e.text === '张伟')).toBe(
      true
    );
    expect(line0Results!.some((e) => e.type === PiiEntityType.ADDRESS)).toBe(true);

    const line1Results = results.get(lines[1]!);
    expect(line1Results).toBeDefined();
    // Non-person stop words should not produce false PERSON entities
    expect(line1Results!.filter((e) => e.type === PiiEntityType.PERSON)).toHaveLength(0);
  });
});
