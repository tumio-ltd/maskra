import { describe, expect, it } from 'vitest';
import {
  decodeCtcGreedy,
  parseCharacterDictionary,
  softmax,
} from '../../src/core/ocr/ctc_decoder.js';

describe('WP-104.3 CTC Greedy Decoder & Confidence Calculation', () => {
  const sampleDict = ['A', 'B', 'C', '中', '国'];

  describe('parseCharacterDictionary', () => {
    it('should parse newline-delimited character tokens', () => {
      const content = 'A\nB\nC\n中\n国\n';
      const dict = parseCharacterDictionary(content);
      expect(dict).toEqual(['A', 'B', 'C', '中', '国']);
    });
  });

  describe('softmax', () => {
    it('should normalize logits into probabilities that sum to 1.0', () => {
      const logits = new Float32Array([1.0, 2.0, 3.0]);
      const probs = softmax(logits, 0, 3);
      expect(probs).toHaveLength(3);

      let sum = 0;
      for (let i = 0; i < probs.length; i++) {
        sum += probs[i]!;
      }
      expect(sum).toBeCloseTo(1.0, 4);
      expect(probs[2]).toBeGreaterThan(probs[1]!);
      expect(probs[1]).toBeGreaterThan(probs[0]!);
    });
  });

  describe('decodeCtcGreedy', () => {
    it('should decode non-blank characters and collapse consecutive identical tokens', () => {
      // timeSteps = 6, classCount = 6 (0: blank, 1: A, 2: B, 3: C, 4: 中, 5: 国)
      // Sequence: [1, 1, 0, 2, 4, 4] -> A, (blank), B, 中 (collapsed) -> "AB中"
      const timeSteps = 6;
      const classCount = 6;
      const probs = new Float32Array(timeSteps * classCount).fill(0.01);

      const sequence = [1, 1, 0, 2, 4, 4];
      for (let t = 0; t < timeSteps; t++) {
        probs[t * classCount + sequence[t]!] = 0.95;
      }

      const result = decodeCtcGreedy(probs, timeSteps, classCount, sampleDict, false);

      expect(result.text).toBe('AB中');
      expect(result.charConfidences).toHaveLength(3);
      expect(result.confidence).toBeCloseTo(0.95, 2);
    });

    it('should return empty string and 0 confidence when all tokens are blank', () => {
      const timeSteps = 4;
      const classCount = 6;
      const probs = new Float32Array(timeSteps * classCount).fill(0.01);

      // All blank (index 0 has highest prob)
      for (let t = 0; t < timeSteps; t++) {
        probs[t * classCount + 0] = 0.99;
      }

      const result = decodeCtcGreedy(probs, timeSteps, classCount, sampleDict, false);

      expect(result.text).toBe('');
      expect(result.confidence).toBe(0);
      expect(result.charConfidences).toHaveLength(0);
    });
  });
});
