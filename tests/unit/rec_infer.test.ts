import * as ort from 'onnxruntime-node';
import { describe, expect, it, vi } from 'vitest';
import { createDummyTensor, OrtSessionManager } from '../../src/core/ocr/ort_session.js';
import { TextRecognizerOperator } from '../../src/core/ocr/rec_infer.js';

describe('WP-104.2 CRNN/SVTR Recognition Forward Inference Operator', () => {
  it('should throw an error when recognition session is missing', async () => {
    const sessionManager = new OrtSessionManager();
    const operator = new TextRecognizerOperator(sessionManager, 'ocr_rec');
    const dummyTensor = createDummyTensor([1, 3, 48, 120]);

    await expect(operator.infer(dummyTensor)).rejects.toThrow(
      /Recognition session 'ocr_rec' not found/
    );
  });

  it('should execute inference and extract [B, T, C] output predictions', async () => {
    const sessionManager = new OrtSessionManager();
    const timeSteps = 30;
    const classCount = 6625;
    const mockOutputTensor = new ort.Tensor(
      'float32',
      new Float32Array(1 * timeSteps * classCount),
      [1, timeSteps, classCount]
    );

    const mockSession = {
      inputNames: ['x'],
      outputNames: ['softmax'],
      run: vi.fn().mockResolvedValue({ softmax: mockOutputTensor }),
    } as unknown as ort.InferenceSession;

    const createSpy = vi.spyOn(ort.InferenceSession, 'create').mockResolvedValue(mockSession);
    await sessionManager.loadSession('ocr_rec', 'dummy_rec.onnx', { warmup: false });

    const operator = new TextRecognizerOperator(sessionManager, 'ocr_rec');
    const inputTensor = createDummyTensor([1, 3, 48, 120]);
    const result = await operator.infer(inputTensor);

    expect(result.batchSize).toBe(1);
    expect(result.timeSteps).toBe(30);
    expect(result.classCount).toBe(6625);
    expect(result.data.length).toBe(30 * 6625);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);

    createSpy.mockRestore();
  });
});
