/**
 * Unit Tests for Anchor and Double-Array Trie Multi-Source Collision Arbiter (WP-106.3)
 * Tests confidence boosting to 0.99 upon dual-source hit
 */

import { describe, it, expect, beforeEach } from 'vitest';
import {
  detectAnchorsAndTrie,
  AnchorTrieDetector,
} from '../../src/core/pii/anchors/anchor-trie-arbiter.js';
import { PiiEntityType } from '../../src/core/types/pii.js';

describe('WP-106.3 Anchor & Trie Multi-Source Collision Arbiter', () => {
  let detector: AnchorTrieDetector;

  beforeEach(() => {
    detector = new AnchorTrieDetector();
  });

  it('TC-201: should boost person entity confidence to 0.99 when both anchor and surname hit', () => {
    const line = '投保人：张伟，同意本保单各项保险责任与声明。';
    const entities = detectAnchorsAndTrie(line);

    expect(entities).toHaveLength(1);
    const person = entities[0]!;
    expect(person.type).toBe(PiiEntityType.PERSON);
    expect(person.text).toBe('张伟');
    // Multi-source collision: anchor + surname hits -> confidence must be 0.99
    expect(person.confidence).toBe(0.99);
    expect(person.sourceStage).toBe('STAGE_1_ANCHOR');
  });

  it('TC-202: should boost rare surname confidence to 0.99 when preceded by anchor', () => {
    const line = '被保险人：仉建国，经核保符合标准体承保条件。';
    const entities = detectAnchorsAndTrie(line);

    expect(entities).toHaveLength(1);
    const person = entities[0]!;
    expect(person.type).toBe(PiiEntityType.PERSON);
    expect(person.text).toBe('仉建国');
    expect(person.confidence).toBe(0.99);
  });

  it('should boost compound surname confidence to 0.99 when preceded by anchor', () => {
    const line = '身故受益人：欧阳震华，受益份额：100%。';
    const entities = detectAnchorsAndTrie(line);

    expect(entities).toHaveLength(1);
    const person = entities[0]!;
    expect(person.type).toBe(PiiEntityType.PERSON);
    expect(person.text).toBe('欧阳震华');
    expect(person.confidence).toBe(0.99);
  });

  it('TC-204: should fuse address anchor and Trie division into contiguous 0.99 address entity', () => {
    const line = '通信地址：北京市海淀区中关村南大街1号院3号楼，邮政编码：100080。';
    const entities = detectAnchorsAndTrie(line);

    const address = entities.find((e) => e.type === PiiEntityType.ADDRESS);
    expect(address).toBeDefined();
    expect(address!.text).toBe('北京市海淀区中关村南大街1号院3号楼');
    expect(address!.confidence).toBe(0.99);
  });

  it('should support whitelist filtering in AnchorTrieDetector', async () => {
    const line = '投保人：张伟，被保险人：李明。';

    const before = detector.detectSync(line);
    expect(before).toHaveLength(2);

    await detector.loadWhitelist(['张伟']);
    const after = detector.detectSync(line);
    expect(after).toHaveLength(1);
    expect(after[0]!.text).toBe('李明');
  });
});
