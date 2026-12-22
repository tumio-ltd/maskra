/**
 * CTC Greedy Decoder & Confidence Calculation for PP-OCRv4 (WP-104.3)
 * Maps sequence logits to recognized strings via CTC alignment, deduplication, and blank skipping
 * @module maskra/core/ocr/ctc_decoder
 */

export interface DecodedText {
  /** Decoded plain text string */
  text: string;
  /** Mean confidence score (0.0 ~ 1.0) */
  confidence: number;
  /** Individual character confidence scores */
  charConfidences: number[];
}

/**
 * Loads a newline-separated character dictionary file into an array of characters.
 */
export function parseCharacterDictionary(content: string): string[] {
  // PP-OCR dictionary: each line is one character/token
  const lines = content.split(/\r?\n/);
  const dict: string[] = [];
  for (const line of lines) {
    if (line.length > 0) {
      dict.push(line);
    }
  }
  return dict;
}

/**
 * Performs softmax on a slice of logits to compute probabilities.
 */
export function softmax(logits: Float32Array, offset: number, length: number): Float32Array {
  let max = -Infinity;
  for (let i = 0; i < length; i++) {
    const val = logits[offset + i]!;
    if (val > max) max = val;
  }

  let sum = 0;
  const probs = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    const exp = Math.exp(logits[offset + i]! - max);
    probs[i] = exp;
    sum += exp;
  }

  for (let i = 0; i < length; i++) {
    probs[i] = probs[i]! / (sum || 1);
  }

  return probs;
}

/**
 * CTC Greedy Search Decoder.
 * Decodes [T, C] probability or logit sequence into characters with blank collapsing.
 * In PP-OCRv4: index 0 is <blank>.
 */
export function decodeCtcGreedy(
  logitsOrProbs: Float32Array,
  timeSteps: number,
  classCount: number,
  dictionary: readonly string[],
  isLogits = false
): DecodedText {
  const chars: string[] = [];
  const confidences: number[] = [];

  let lastIdx = 0; // Blank index

  for (let t = 0; t < timeSteps; t++) {
    const offset = t * classCount;

    let maxIdx = 0;
    let maxVal = -Infinity;

    for (let c = 0; c < classCount; c++) {
      const val = logitsOrProbs[offset + c]!;
      if (val > maxVal) {
        maxVal = val;
        maxIdx = c;
      }
    }

    let confidence = maxVal;
    if (isLogits) {
      // Softmax to get probability
      let sumExp = 0;
      for (let c = 0; c < classCount; c++) {
        sumExp += Math.exp(logitsOrProbs[offset + c]! - maxVal);
      }
      confidence = 1.0 / (sumExp || 1.0);
    }

    // CTC Collapse rules:
    // 1. Index 0 is blank -> reset lastIdx to 0
    // 2. Index > 0 and different from lastIdx -> emit character
    if (maxIdx === 0) {
      lastIdx = 0;
    } else if (maxIdx !== lastIdx) {
      // Character index in dictionary is maxIdx - 1
      const dictIdx = maxIdx - 1;
      const char = dictionary[dictIdx] || '';
      if (char) {
        chars.push(char);
        confidences.push(Math.max(0, Math.min(1, confidence)));
      }
      lastIdx = maxIdx;
    }
  }

  const text = chars.join('');
  let meanConfidence = 0;
  if (confidences.length > 0) {
    const sum = confidences.reduce((acc, c) => acc + c, 0);
    meanConfidence = sum / confidences.length;
  }

  return {
    text,
    confidence: Number(meanConfidence.toFixed(4)),
    charConfidences: confidences,
  };
}
