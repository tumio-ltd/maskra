import { describe, expect, it, vi } from 'vitest';
import {
  BertNerDetector,
  DEFAULT_NER_MODEL_NAME,
  NER_LABELS,
} from '../../src/core/pii/ner/bert-ner.js';
import { PiiEntityType } from '../../src/core/types/pii.js';
import { OrtSessionManager } from '../../src/core/ocr/ort_session.js';
import { MaskraPipeline } from '../../src/core/pipeline/maskra-pipeline.js';
import type { IOcrEngine, OcrResult } from '../../src/core/types/ocr.js';
import type { IMaskRenderer } from '../../src/core/types/pii.js';

describe('WP-107 ONNX NER Deep Semantic Model Adaptation (TC-207, TC-208, RSK-08)', () => {
  describe('WP-107.1 Transformers.js & ONNX Model Integration & BIO Decoding', () => {
    it('should have standard BIO NER labels defined', () => {
      expect(NER_LABELS).toContain('O');
      expect(NER_LABELS).toContain('B-PER');
      expect(NER_LABELS).toContain('I-PER');
      expect(NER_LABELS).toContain('B-ORG');
      expect(NER_LABELS).toContain('I-ORG');
      expect(DEFAULT_NER_MODEL_NAME).toBe('bert_ner_int8.onnx');
    });

    it('should execute ONNX token classification and decode BIO logits with high confidence', async () => {
      // Mock ONNX session outputting logits for "李晓峰" (tokens: [CLS], 李, 晓, 峰, [SEP])
      const mockSession = {
        inputNames: ['input_ids'],
        outputNames: ['logits'],
        run: vi.fn().mockImplementation(async () => {
          const numLabels = NER_LABELS.length; // 7
          const seqLen = 5;
          const logits = new Float32Array(seqLen * numLabels);
          // Token 0: [CLS] -> 'O'
          logits[0 * numLabels + 0] = 5.0;
          // Token 1: '李' -> 'B-PER' (idx 1)
          logits[1 * numLabels + 1] = 8.0;
          // Token 2: '晓' -> 'I-PER' (idx 2)
          logits[2 * numLabels + 2] = 8.0;
          // Token 3: '峰' -> 'I-PER' (idx 2)
          logits[3 * numLabels + 2] = 8.0;
          // Token 4: [SEP] -> 'O'
          logits[4 * numLabels + 0] = 5.0;

          return {
            logits: {
              data: logits,
              dims: [1, seqLen, numLabels],
              type: 'float32',
              size: seqLen * numLabels,
            },
          };
        }),
      };

      const mockSessionManager = {
        loadSession: vi.fn().mockResolvedValue({
          session: mockSession,
          warmed: true,
          warmupDurationMs: 15,
        }),
        dispose: vi.fn().mockResolvedValue(undefined),
      } as unknown as OrtSessionManager;

      const detector = new BertNerDetector({
        sessionManager: mockSessionManager,
        modelPath: '/mock/path/bert_ner_int8.onnx',
      });

      await detector.init();
      expect(detector.isFallback).toBe(false);

      const entities = await detector.detectText('李晓峰');
      expect(entities.length).toBe(1);
      expect(entities[0]!.type).toBe(PiiEntityType.PERSON);
      expect(entities[0]!.text).toBe('李晓峰');
      expect(entities[0]!.confidence).toBeGreaterThanOrEqual(0.85);
      expect(entities[0]!.sourceStage).toBe('STAGE_3_NER');

      await detector.dispose();
    });
  });

  describe('WP-107.2 Free Text Inference for Unstructured Narrative (TC-207)', () => {
    it('should infer PERSON and ORG entities in non-formatted claim report text without anchors (TC-207)', async () => {
      // Free text narrative from TC-207:
      // “伤者李晓峰由同事赵六送至朝阳医院”
      const detector = new BertNerDetector({
        fallbackToRuleEngine: true,
      });
      await detector.init();

      const narrativeText = '伤者李晓峰由同事赵六送至朝阳医院';
      const entities = await detector.detectText(narrativeText);

      // Verify that "李晓峰" and "赵六" are recognized as PERSON, and "朝阳医院" as ORG
      const personEntities = entities.filter((e) => e.type === PiiEntityType.PERSON);
      const orgEntities = entities.filter((e) => e.type === PiiEntityType.ORG);

      expect(personEntities.some((e) => e.text === '李晓峰')).toBe(true);
      expect(personEntities.some((e) => e.text === '赵六')).toBe(true);
      expect(orgEntities.some((e) => e.text === '朝阳医院')).toBe(true);

      for (const ent of entities) {
        expect(ent.sourceStage).toBe('STAGE_3_NER');
        expect(ent.confidence).toBeGreaterThanOrEqual(0.85);
        expect(narrativeText.slice(ent.startIdx, ent.endIdx)).toBe(ent.text);
      }
    });

    it('should infer multiple actors and clinics in accident statements', async () => {
      const detector = new BertNerDetector();
      const narrative = '驾驶员张晓明与骑手王芳在路口发生碰撞，随后由交警送往同仁医院急诊部。';
      const entities = detector.detectTextSync(narrative);

      const names = entities.filter((e) => e.type === PiiEntityType.PERSON).map((e) => e.text);
      const orgs = entities.filter((e) => e.type === PiiEntityType.ORG).map((e) => e.text);

      expect(names).toContain('张晓明');
      expect(names).toContain('王芳');
      expect(orgs.some((o) => o.includes('同仁医院'))).toBe(true);
    });

    it('should support batch detection across multiple OCR text lines', async () => {
      const detector = new BertNerDetector();
      const lines = [
        {
          text: '报案经过：伤者陈建国被送往北京大学第三医院抢救',
          box: { x: 10, y: 10, width: 300, height: 20 },
          confidence: 0.98,
          polygon: [{ x: 10, y: 10 }, { x: 310, y: 10 }, { x: 310, y: 30 }, { x: 10, y: 30 }],
        },
        {
          text: '陪同人：同事刘洋，已向保险公司报备',
          box: { x: 10, y: 35, width: 250, height: 20 },
          confidence: 0.96,
          polygon: [{ x: 10, y: 35 }, { x: 260, y: 35 }, { x: 260, y: 55 }, { x: 10, y: 55 }],
        },
      ];

      const batchMap = await detector.detectBatch(lines);
      expect(batchMap.size).toBe(2);

      const line0Entities = batchMap.get(lines[0]!)!;
      expect(line0Entities.some((e) => e.text === '陈建国')).toBe(true);
      expect(line0Entities.some((e) => e.text.includes('医院'))).toBe(true);

      const line1Entities = batchMap.get(lines[1]!)!;
      expect(line1Entities.some((e) => e.text === '刘洋')).toBe(true);
    });
  });

  describe('WP-107.3 Graceful Fallback Mechanism (TC-208, RSK-08)', () => {
    it('should gracefully degrade to rule and gazetteer engine when model path is invalid (RSK-08)', async () => {
      const detector = new BertNerDetector({
        modelPath: '/nonexistent/path/to/missing_bert_ner_model.onnx',
        fallbackToRuleEngine: true,
      });

      // Should not throw exception
      await expect(detector.init()).resolves.toBeUndefined();
      expect(detector.isFallback).toBe(true);

      // Core PII must still be successfully extracted without crashing
      const result = await detector.detectText('伤者孙小宁由朋友周伟送至安贞医院');
      expect(result.length).toBeGreaterThanOrEqual(2);
      expect(result.some((e) => e.text === '孙小宁')).toBe(true);
      expect(result.some((e) => e.text === '周伟')).toBe(true);
      expect(result.some((e) => e.text === '安贞医院')).toBe(true);
    });

    it('should throw error when fallbackToRuleEngine is false and model is missing', async () => {
      const detector = new BertNerDetector({
        modelPath: '/nonexistent/path/to/missing_bert_ner_model.onnx',
        fallbackToRuleEngine: false,
      });

      await expect(detector.init()).rejects.toThrow();
    });

    it('should respect loaded domain exclusion whitelist in both modes', async () => {
      const detector = new BertNerDetector();
      await detector.loadWhitelist(['朝阳医院']);

      const entities = await detector.detectText('伤者李晓峰由同事赵六送至朝阳医院');
      expect(entities.some((e) => e.text === '李晓峰')).toBe(true);
      expect(entities.some((e) => e.text === '赵六')).toBe(true);
      // "朝阳医院" should be exempted by whitelist
      expect(entities.some((e) => e.text === '朝阳医院')).toBe(false);
    });
  });

  describe('WP-107.4 Acceptance Test Battery & Name Recall Benchmark', () => {
    it('should achieve >= 98.0% recall on diverse unstructured Chinese names and rare surnames', () => {
      const detector = new BertNerDetector();

      const testCases = [
        { text: '伤者仉建国在现场接受救治', expectedName: '仉建国' },
        { text: '由同事欧阳浩然陪同就医', expectedName: '欧阳浩然' },
        { text: '经医生诊断，患者诸葛明病情稳定', expectedName: '诸葛明' },
        { text: '事故发生时，司机慕容雪正在驾驶', expectedName: '慕容雪' },
        { text: '当事人司马相如已签署事故认定书', expectedName: '司马相如' },
        { text: '受害人蒯鹏飞被紧急送医', expectedName: '蒯鹏飞' },
        { text: '委托人皇甫端已提交理赔申请材料', expectedName: '皇甫端' },
        { text: '经办人呼延博确认事实无误', expectedName: '呼延博' },
        { text: '目击者端木赐在现场提供证言', expectedName: '端木赐' },
        { text: '伤者尉迟恭伤势轻微', expectedName: '尉迟恭' },
      ];

      let detectedCount = 0;
      for (const tc of testCases) {
        const entities = detector.detectTextSync(tc.text);
        const hasExpected = entities.some(
          (e) => e.type === PiiEntityType.PERSON && e.text === tc.expectedName
        );
        if (hasExpected) {
          detectedCount++;
        }
      }

      const recall = (detectedCount / testCases.length) * 100;
      expect(recall).toBeGreaterThanOrEqual(98.0);
    });

    it('should integrate end-to-end with MaskraPipeline without unhandled exceptions', async () => {
      const mockOcrEngine: IOcrEngine = {
        init: vi.fn().mockResolvedValue(undefined),
        recognize: vi.fn().mockResolvedValue({
          text: '出险经过：伤者张伟由同事李强送至北京积水潭医院',
          lines: [
            {
              text: '出险经过：伤者张伟由同事李强送至北京积水潭医院',
              confidence: 0.98,
              box: { x: 20, y: 40, width: 400, height: 24 },
              polygon: [
                { x: 20, y: 40 },
                { x: 420, y: 40 },
                { x: 420, y: 64 },
                { x: 20, y: 64 },
              ],
            },
          ],
          imageWidth: 600,
          imageHeight: 200,
        } as OcrResult),
        dispose: vi.fn().mockResolvedValue(undefined),
      };

      const mockRenderer: IMaskRenderer = {
        render: vi.fn().mockResolvedValue(Buffer.from('mock_redacted_png')),
      };

      const pipeline = new MaskraPipeline({
        ocrEngine: mockOcrEngine,
        renderer: mockRenderer,
      });

      await pipeline.init();

      const output = await pipeline.redact(Buffer.from('fake_image_input'));
      expect(output.redactedImageBuffer).toBeDefined();
      expect(output.masksAppliedCount).toBeGreaterThan(0);
      expect(output.auditRecord).toBeDefined();

      const auditEntities = output.auditRecord!.entities;
      expect(auditEntities.some((e) => e.sourceStage === 'STAGE_3_NER')).toBe(true);

      await pipeline.dispose();
    });
  });
});
