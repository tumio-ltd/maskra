import { describe, expect, it } from 'vitest';
import {
  createSessionOptions,
  getHardwareVectorizationInfo,
} from '../../src/core/ocr/ort_config.js';

describe('WP-102.1 ONNX Runtime Configuration & SIMD', () => {
  it('should generate default session options with intraOpNumThreads=4 and graphOptimizationLevel=all', () => {
    const opts = createSessionOptions();
    expect(opts.intraOpNumThreads).toBe(4);
    expect(opts.interOpNumThreads).toBe(1);
    expect(opts.executionMode).toBe('sequential');
    expect(opts.graphOptimizationLevel).toBe('all');
  });

  it('should allow overriding session options', () => {
    const opts = createSessionOptions({
      intraOpNumThreads: 8,
      interOpNumThreads: 2,
      executionMode: 'parallel',
      graphOptimizationLevel: 'extended',
    });
    expect(opts.intraOpNumThreads).toBe(8);
    expect(opts.interOpNumThreads).toBe(2);
    expect(opts.executionMode).toBe('parallel');
    expect(opts.graphOptimizationLevel).toBe('extended');
  });

  it('should report hardware vectorization capability', () => {
    const info = getHardwareVectorizationInfo();
    expect(typeof info.arch).toBe('string');
    expect(typeof info.platform).toBe('string');
    expect(typeof info.simdExpected).toBe('boolean');
    if (process.arch === 'x64' || process.arch === 'arm64') {
      expect(info.simdExpected).toBe(true);
    }
  });
});
