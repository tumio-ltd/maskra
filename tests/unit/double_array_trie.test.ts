/**
 * Unit Tests for Double-Array Trie (DATrie) and Gazetteers (WP-106.2)
 * Tests TC-204, surname lookups, rare surname support, and memory limit (<12MB)
 */

import { describe, it, expect } from 'vitest';
import { DoubleArrayTrie } from '../../src/core/pii/gazetteers/double-array-trie.js';
import {
  hasValidSurnamePrefix,
  detectAddressesViaTrie,
  getGazetteerMemoryBytes,
} from '../../src/core/pii/gazetteers/trie-service.js';
import { PiiEntityType } from '../../src/core/types/pii.js';

describe('WP-106.2 Double-Array Trie State Machine & Gazetteers', () => {
  describe('DoubleArrayTrie Core Mechanism', () => {
    it('should build and perform exact match and prefix search accurately', () => {
      const trie = new DoubleArrayTrie();
      const words = ['北京', '北京市', '中关村', '中关村南大街', '海淀区'];
      trie.build(words);

      expect(trie.exactMatch('北京')).toBeGreaterThanOrEqual(0);
      expect(trie.exactMatch('北京市')).toBeGreaterThanOrEqual(0);
      expect(trie.exactMatch('上海')).toBe(-1);

      // Common prefix search
      const prefixes = trie.commonPrefixSearch('北京市海淀区');
      expect(prefixes).toHaveLength(2);
      expect(prefixes[0]!.word).toBe('北京');
      expect(prefixes[1]!.word).toBe('北京市');

      // Longest prefix search
      const longest = trie.longestPrefixSearch('北京市海淀区');
      expect(longest).not.toBeNull();
      expect(longest!.word).toBe('北京市');
    });

    it('should scan text and extract non-overlapping longest matches', () => {
      const trie = new DoubleArrayTrie();
      trie.build(['中关村', '中关村南大街', '海淀区', '北京市']);

      const text = '位于北京市海淀区中关村南大街1号院';
      const matches = trie.scanLongestMatches(text);

      expect(matches).toHaveLength(3);
      expect(matches[0]!.word).toBe('北京市');
      expect(matches[1]!.word).toBe('海淀区');
      expect(matches[2]!.word).toBe('中关村南大街');
    });
  });

  describe('Chinese Surnames Gazetteer (百家姓、复姓与生僻姓)', () => {
    it('should recognize common single-character surnames', () => {
      expect(hasValidSurnamePrefix('李雷')).toBe(true);
      expect(hasValidSurnamePrefix('王芳')).toBe(true);
      expect(hasValidSurnamePrefix('张伟')).toBe(true);
      expect(hasValidSurnamePrefix('刘强')).toBe(true);
    });

    it('should recognize rare Chinese surnames (仉、蒯、訾、缑、爨等)', () => {
      expect(hasValidSurnamePrefix('仉建国')).toBe(true);
      expect(hasValidSurnamePrefix('蒯大富')).toBe(true);
      expect(hasValidSurnamePrefix('訾晓峰')).toBe(true);
      expect(hasValidSurnamePrefix('缑丽丽')).toBe(true);
      expect(hasValidSurnamePrefix('爨宝子')).toBe(true);
      expect(hasValidSurnamePrefix('宓小波')).toBe(true);
    });

    it('should recognize compound surnames (诸葛、欧阳、司马等)', () => {
      expect(hasValidSurnamePrefix('诸葛孔明')).toBe(true);
      expect(hasValidSurnamePrefix('欧阳震华')).toBe(true);
      expect(hasValidSurnamePrefix('司马光')).toBe(true);
      expect(hasValidSurnamePrefix('上官婉儿')).toBe(true);
    });

    it('should reject strings that do not start with a valid surname', () => {
      expect(hasValidSurnamePrefix('测试')).toBe(false);
      expect(hasValidSurnamePrefix('汽车')).toBe(false);
      expect(hasValidSurnamePrefix('')).toBe(false);
    });
  });

  describe('TC-204: Administrative Divisions & Full Address Capture', () => {
    it('TC-204: should detect full contiguous address without truncation', () => {
      const line = '投保人现住址：北京市海淀区中关村南大街1号院3号楼，联系电话：13800138000。';
      const entities = detectAddressesViaTrie(line);

      expect(entities.length).toBeGreaterThanOrEqual(1);
      const addressEntity = entities[0]!;
      expect(addressEntity.type).toBe(PiiEntityType.ADDRESS);
      expect(addressEntity.text).toBe('北京市海淀区中关村南大街1号院3号楼');
      expect(line.substring(addressEntity.startIdx, addressEntity.endIdx)).toBe(
        '北京市海淀区中关村南大街1号院3号楼'
      );
      expect(addressEntity.sourceStage).toBe('STAGE_2_TRIE');
    });

    it('should detect Shanghai multi-district address with road and room number', () => {
      const line = '工作单位通信地址：上海市浦东新区陆家嘴环路1000号恒生银行大厦25层。';
      const entities = detectAddressesViaTrie(line);

      expect(entities.length).toBeGreaterThanOrEqual(1);
      const address = entities[0]!;
      expect(address.type).toBe(PiiEntityType.ADDRESS);
      expect(address.text).toContain('上海市浦东新区陆家嘴环路1000号');
    });
  });

  describe('Memory Footprint Constraint (<12MB)', () => {
    it('should verify total Trie memory usage is strictly under 12MB', () => {
      const bytes = getGazetteerMemoryBytes();
      const megabytes = bytes / (1024 * 1024);

      // Memory footprint constraint specified in WBS: <12MB
      expect(megabytes).toBeLessThan(12);
      // In practice, our compact Int32Array structure is around ~1MB
      expect(megabytes).toBeLessThan(5);
    });
  });
});
