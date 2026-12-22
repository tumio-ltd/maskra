import { describe, expect, it } from 'vitest';
import {
  MASKRA_VERSION,
  MaskraError,
  MaskraErrorCode,
  PiiEntityType,
  type AuditRecord,
  type BatchAuditReport,
  type BatchItemOutput,
  type BoundingBox,
  type DetectedEntity,
  type OcrResult,
  type OcrTextLine,
  type PipelineOutput,
  type Polygon4,
  type RedactionMask,
} from '../../src/index.js';

describe('WP-101 Core Types & Contracts Verification', () => {
  it('should export the expected MASKRA_VERSION', () => {
    expect(MASKRA_VERSION).toBe('0.1.0');
  });

  describe('PiiEntityType Enum', () => {
    it('should contain all 18 standard PII entity types', () => {
      const expectedTypes = [
        'PERSON',
        'PERSON_EN',
        'ID_CARD',
        'PHONE',
        'USCC',
        'SSN',
        'PASSPORT',
        'CREDIT_CARD',
        'IBAN',
        'EMAIL',
        'ADDRESS',
        'ADDRESS_EN',
        'ORG',
        'TAX_ID',
        'LEGAL_REP',
        'CORP_BANK_ACCOUNT',
        'TRADE_SECRET_ID',
        'CUSTOM',
      ];

      expect(Object.keys(PiiEntityType)).toHaveLength(expectedTypes.length);
      for (const type of expectedTypes) {
        expect(PiiEntityType[type as keyof typeof PiiEntityType]).toBe(type);
      }
    });
  });

  describe('MaskraError & Error Codes', () => {
    it('should properly instantiate MaskraError with code and stage', () => {
      const err = new MaskraError(
        'Failed to decode input image',
        MaskraErrorCode.ERR_IMAGE_DECODE_FAILED,
        'DECODE',
        { mimeType: 'image/fake' }
      );

      expect(err).toBeInstanceOf(Error);
      expect(err).toBeInstanceOf(MaskraError);
      expect(err.name).toBe('MaskraError');
      expect(err.message).toBe('Failed to decode input image');
      expect(err.code).toBe(MaskraErrorCode.ERR_IMAGE_DECODE_FAILED);
      expect(err.stage).toBe('DECODE');
      expect(err.details).toEqual({ mimeType: 'image/fake' });
    });

    it('should maintain prototype chain across Error checks', () => {
      const err = new MaskraError(
        'Zero text lines found in input image',
        MaskraErrorCode.ERR_ZERO_TEXT_DETECTED,
        'OCR'
      );
      expect(Object.getPrototypeOf(err)).toBe(MaskraError.prototype);
    });
  });

  describe('Geometry and Coordinates', () => {
    it('should construct valid BoundingBox and Polygon4', () => {
      const bbox: BoundingBox = { left: 10, top: 20, width: 100, height: 40 };
      const polygon: Polygon4 = [
        { x: 10, y: 20 },
        { x: 110, y: 20 },
        { x: 110, y: 60 },
        { x: 10, y: 60 },
      ];

      expect(bbox.width).toBe(100);
      expect(polygon).toHaveLength(4);
      expect(polygon[0].x).toBe(10);
      expect(polygon[2].y).toBe(60);
    });
  });

  describe('OCR & Entity Contracts', () => {
    it('should construct valid OcrTextLine and OcrResult', () => {
      const line: OcrTextLine = {
        polygon: [
          { x: 0, y: 0 },
          { x: 50, y: 0 },
          { x: 50, y: 20 },
          { x: 0, y: 20 },
        ],
        bbox: { left: 0, top: 0, width: 50, height: 20 },
        text: '张三 110101199001011234',
        confidence: 0.98,
      };

      const result: OcrResult = {
        lines: [line],
        imageWidth: 800,
        imageHeight: 600,
        durationMs: 45,
      };

      expect(result.lines).toHaveLength(1);
      expect(result.lines[0].text).toContain('张三');
    });

    it('should construct valid DetectedEntity and RedactionMask', () => {
      const entity: DetectedEntity = {
        type: PiiEntityType.ID_CARD,
        text: '110101199001011234',
        startIdx: 3,
        endIdx: 21,
        confidence: 0.99,
        sourceStage: 'STAGE_1_REGEX',
      };

      const mask: RedactionMask = {
        targetBox: { left: 30, top: 0, width: 120, height: 20 },
        entityType: PiiEntityType.ID_CARD,
        strategy: 'black_box',
        padding: 3,
      };

      expect(entity.sourceStage).toBe('STAGE_1_REGEX');
      expect(mask.strategy).toBe('black_box');
      expect(mask.padding).toBe(3);
    });
  });

  describe('BatchItemOutput Discriminated Union', () => {
    it('should narrow correctly on ok: true and ok: false', () => {
      const successOutput: PipelineOutput = {
        redactedImageBuffer: Buffer.from('test-buffer'),
        masksAppliedCount: 2,
      };

      const successItem: BatchItemOutput = {
        id: 'item-1',
        ok: true,
        output: successOutput,
      };

      const failItem: BatchItemOutput = {
        id: 'item-2',
        ok: false,
        error: new MaskraError('IPC break', MaskraErrorCode.ERR_IPC_TIMEOUT, 'IPC'),
      };

      if (successItem.ok) {
        expect(successItem.output.masksAppliedCount).toBe(2);
      } else {
        throw new Error('Expected ok: true');
      }

      if (!failItem.ok) {
        expect(failItem.error.code).toBe(MaskraErrorCode.ERR_IPC_TIMEOUT);
      } else {
        throw new Error('Expected ok: false');
      }
    });
  });

  describe('Audit Record Contracts', () => {
    it('should structure compliance AuditRecord and BatchAuditReport', () => {
      const record: AuditRecord = {
        jobId: 'job-101',
        generatedAt: new Date().toISOString(),
        engineVersion: '0.1.0',
        sourceImage: {
          fileName: 'policy_001.png',
          sha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
          width: 1200,
          height: 1600,
        },
        stats: {
          totalEntitiesFound: 1,
          totalMasksApplied: 1,
          entityCounts: {
            [PiiEntityType.PERSON]: 1,
          },
        },
        entities: [
          {
            type: PiiEntityType.PERSON,
            textSha256: 'b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9',
            textLength: 2,
            box: { left: 100, top: 200, width: 60, height: 25 },
            confidence: 0.99,
            sourceStage: 'STAGE_1_ANCHOR',
          },
        ],
        timings: {
          ocrMs: 60,
          detectionMs: 15,
          interpolationMs: 5,
          renderingMs: 10,
          totalMs: 90,
        },
      };

      const batchReport: BatchAuditReport = {
        jobId: 'batch-101',
        generatedAt: new Date().toISOString(),
        engineVersion: '0.1.0',
        totalProcessed: 1,
        totalFailed: 0,
        records: [record],
      };

      expect(batchReport.totalProcessed).toBe(1);
      expect(batchReport.records[0].entities[0].type).toBe(PiiEntityType.PERSON);
      expect(batchReport.records[0].entities[0].textSha256).toHaveLength(64);
    });
  });
});
