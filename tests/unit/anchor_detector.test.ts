/**
 * Unit Tests for Document Prefix Anchor Guidance Detector (WP-106.1)
 * Tests TC-201, TC-202, and address anchor capture
 */

import { describe, it, expect } from 'vitest';
import { detectAnchoredEntities } from '../../src/core/pii/anchors/anchor-detector.js';
import { PiiEntityType } from '../../src/core/types/pii.js';

describe('WP-106.1 Policy Prefix Anchor Guidance Detector', () => {
  it('TC-201: should detect Chinese name when preceded by 投保人 anchor', () => {
    const text = '投保人：张伟，同意本保险合同所载全部免责条款与投保声明。';
    const entities = detectAnchoredEntities(text);

    expect(entities.length).toBeGreaterThanOrEqual(1);
    const person = entities.find((e) => e.type === PiiEntityType.PERSON);
    expect(person).toBeDefined();
    expect(person!.text).toBe('张伟');
    expect(text.substring(person!.startIdx, person!.endIdx)).toBe('张伟');
    expect(person!.sourceStage).toBe('STAGE_1_ANCHOR');
  });

  it('TC-202: should detect rare Chinese surname when preceded by 被保险人 anchor', () => {
    const text = '被保险人：仉建国（生僻姓氏），与投保人系父子关系。';
    const entities = detectAnchoredEntities(text);

    const person = entities.find((e) => e.text === '仉建国');
    expect(person).toBeDefined();
    expect(person!.type).toBe(PiiEntityType.PERSON);
    expect(text.substring(person!.startIdx, person!.endIdx)).toBe('仉建国');
  });

  it('should capture compound surname (复姓) 4-character names', () => {
    const text = '主被保险人：诸葛孔明 身故受益人：欧阳震华';
    const entities = detectAnchoredEntities(text);

    expect(entities).toHaveLength(2);
    expect(entities[0]!.text).toBe('诸葛孔明');
    expect(entities[0]!.type).toBe(PiiEntityType.PERSON);
    expect(entities[1]!.text).toBe('欧阳震华');
    expect(entities[1]!.type).toBe(PiiEntityType.PERSON);
  });

  it('should ignore non-person stop words like 法定继承人 or 本人', () => {
    const text = '受益人姓名：法定继承人，投保人：本人，连带被保险人：无。';
    const entities = detectAnchoredEntities(text);

    // Stop words should not produce false positive PERSON entities
    expect(entities.filter((e) => e.type === PiiEntityType.PERSON)).toHaveLength(0);
  });

  it('should detect English names following English policy anchors', () => {
    const text = 'Policyholder: William Miller, Primary Beneficiary: Anna Maria Smith.';
    const entities = detectAnchoredEntities(text);

    expect(entities.length).toBeGreaterThanOrEqual(2);
    expect(entities[0]!.type).toBe(PiiEntityType.PERSON_EN);
    expect(entities[0]!.text).toBe('William Miller');
    expect(text.substring(entities[0]!.startIdx, entities[0]!.endIdx)).toBe('William Miller');

    expect(entities[1]!.type).toBe(PiiEntityType.PERSON_EN);
    expect(entities[1]!.text).toBe('Anna Maria Smith');
    expect(text.substring(entities[1]!.startIdx, entities[1]!.endIdx)).toBe('Anna Maria Smith');
  });

  it('should detect Chinese address following address anchors', () => {
    const text = '通信地址：北京市海淀区中关村南大街1号院3号楼，邮编：100080。';
    const entities = detectAnchoredEntities(text);

    const address = entities.find((e) => e.type === PiiEntityType.ADDRESS);
    expect(address).toBeDefined();
    expect(address!.text).toBe('北京市海淀区中关村南大街1号院3号楼');
    expect(text.substring(address!.startIdx, address!.endIdx)).toBe('北京市海淀区中关村南大街1号院3号楼');
  });

  it('should detect Policy Number following policy number anchors', () => {
    const text = '保单号： 040772606030966，保险期间为一年。';
    const entities = detectAnchoredEntities(text);

    const policy = entities.find((e) => e.type === PiiEntityType.CUSTOM);
    expect(policy).toBeDefined();
    expect(policy!.text).toBe('040772606030966');
    expect(text.substring(policy!.startIdx, policy!.endIdx)).toBe('040772606030966');
    expect(policy!.sourceStage).toBe('STAGE_1_ANCHOR');
  });
});
