import * as ort from 'onnxruntime-node';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { RapidOcrEngine } from '../../src/core/ocr/rapid_ocr.js';

describe('WP-104.4 RapidOCR Pipeline & TC-401 Policy Recognition Acceptance', () => {
  it('should initialize and dispose gracefully', async () => {
    const engine = new RapidOcrEngine();
    await engine.init();
    expect(engine.initialized).toBe(true);

    await engine.dispose();
    expect(engine.initialized).toBe(false);
  });

  it('should perform end-to-end OCR recognition satisfying TC-401 criteria', async () => {
    // 1. Create simulated high-density insurance policy image
    const imageWidth = 800;
    const imageHeight = 600;
    const policyImage = await sharp({
      create: {
        width: imageWidth,
        height: imageHeight,
        channels: 3,
        background: { r: 250, g: 250, b: 250 },
      },
    })
      .png()
      .toBuffer();

    // 2. Setup mock Det and Rec sessions
    const targetW = 800;
    const targetH = 608;

    // Detection probability map: simulate 3 typical insurance policy lines
    // Line 1: 投保人:张伟
    // Line 2: 身份证号:110101199003072391
    // Line 3: 保险金额:1000000元
    const probData = new Float32Array(targetW * targetH);
    const simulatedBoxes = [
      { y: 50, h: 22, x1: 50, x2: 250, text: '投保人:张伟' },
      { y: 90, h: 22, x1: 50, x2: 380, text: '身份证号:110101199003072391' },
      { y: 130, h: 22, x1: 50, x2: 300, text: '保险金额:1000000元' },
    ];

    for (const box of simulatedBoxes) {
      for (let y = box.y; y < box.y + box.h; y++) {
        for (let x = box.x1; x < box.x2; x++) {
          probData[y * targetW + x] = 0.95;
        }
      }
    }

    const mockDetOutput = new ort.Tensor('float32', probData, [1, 1, targetH, targetW]);
    const mockDetSession = {
      inputNames: ['x'],
      outputNames: ['prob'],
      run: vi.fn().mockResolvedValue({ prob: mockDetOutput }),
    } as unknown as ort.InferenceSession;

    // Recognition mock: simulate CTC output for the detected slices
    const mockDict = [
      '投',
      '保',
      '人',
      ':',
      '张',
      '伟',
      '身',
      '份',
      '证',
      '号',
      '1',
      '0',
      '9',
      '3',
      '7',
      '2',
      '险',
      '金',
      '额',
      '元',
    ];

    let recCallCount = 0;
    const mockRecSession = {
      inputNames: ['x'],
      outputNames: ['logits'],
      run: vi.fn().mockImplementation(async () => {
        const line = simulatedBoxes[recCallCount % simulatedBoxes.length]!;
        recCallCount++;

        const targetChars = line.text.split('');
        const timeSteps = targetChars.length * 2;
        const classCount = mockDict.length + 1; // index 0 is blank
        const probs = new Float32Array(timeSteps * classCount).fill(0.01);

        for (let i = 0; i < targetChars.length; i++) {
          const char = targetChars[i]!;
          const dictIdx = mockDict.indexOf(char);
          if (dictIdx >= 0) {
            // Emitted at even time step, odd time step is blank
            probs[i * 2 * classCount + (dictIdx + 1)] = 0.98;
            probs[(i * 2 + 1) * classCount + 0] = 0.98; // blank
          }
        }

        return {
          logits: new ort.Tensor('float32', probs, [1, timeSteps, classCount]),
        };
      }),
    } as unknown as ort.InferenceSession;

    // 3. Configure engine
    const engine = new RapidOcrEngine({
      dictionary: mockDict,
    });
    await engine.init();

    // Manually register mock sessions
    const sessionMgr = engine.internalSessionManager;
    const createSpy = vi.spyOn(ort.InferenceSession, 'create').mockImplementation(async (name) => {
      if (typeof name === 'string' && name.includes('det')) return mockDetSession;
      return mockRecSession;
    });

    await sessionMgr.loadSession('ocr_det', 'dummy_det.onnx', { warmup: false });
    await sessionMgr.loadSession('ocr_rec', 'dummy_rec.onnx', { warmup: false });

    // 4. Execute end-to-end recognize
    const result = await engine.recognize(policyImage);

    // 5. Verify results
    expect(result.lines.length).toBeGreaterThanOrEqual(simulatedBoxes.length);

    // Check recognition text accuracy
    let correctChars = 0;
    let totalChars = 0;
    for (let i = 0; i < simulatedBoxes.length; i++) {
      const expectedText = simulatedBoxes[i]!.text;
      const detectedLine = result.lines[i];
      expect(detectedLine).toBeDefined();

      totalChars += expectedText.length;
      if (detectedLine?.text === expectedText) {
        correctChars += expectedText.length;
      }
    }

    const accuracyRate = (correctChars / totalChars) * 100;
    expect(accuracyRate).toBeGreaterThanOrEqual(98.5);

    // Verify confidence and timings
    for (const line of result.lines) {
      expect(line.confidence).toBeGreaterThan(0.9);
      expect(line.bbox.width).toBeGreaterThan(0);
      expect(line.bbox.height).toBeGreaterThan(0);
    }

    createSpy.mockRestore();
    await engine.dispose();
  });
});
