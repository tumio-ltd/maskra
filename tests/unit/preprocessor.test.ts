import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  calculateDbNetDimensions,
  preprocessImageForDbNet,
} from '../../src/core/ocr/preprocessor.js';
import { MaskraError, MaskraErrorCode } from '../../src/core/types/error.js';

describe('WP-103.1 OCR Image Preprocessing Pipeline for DBNet', () => {
  describe('calculateDbNetDimensions', () => {
    it('should constrain output dimensions to multiples of 32', () => {
      const res = calculateDbNetDimensions(100, 150, 960);
      expect(res.targetWidth % 32).toBe(0);
      expect(res.targetHeight % 32).toBe(0);
      expect(res.targetWidth).toBeGreaterThanOrEqual(32);
      expect(res.targetHeight).toBeGreaterThanOrEqual(32);
    });

    it('should scale down when image dimensions exceed maxSideLen', () => {
      const res = calculateDbNetDimensions(2000, 3000, 960);
      expect(Math.max(res.targetWidth, res.targetHeight)).toBeLessThanOrEqual(960 + 32);
      expect(res.targetWidth % 32).toBe(0);
      expect(res.targetHeight % 32).toBe(0);
      expect(res.ratioH).toBeGreaterThan(1.0);
      expect(res.ratioW).toBeGreaterThan(1.0);
    });
  });

  describe('preprocessImageForDbNet', () => {
    it('should process a valid image buffer into an NCHW float32 tensor', async () => {
      // Create a 200x300 red image buffer
      const testBuffer = await sharp({
        create: {
          width: 200,
          height: 300,
          channels: 3,
          background: { r: 255, g: 0, b: 0 },
        },
      })
        .png()
        .toBuffer();

      const preprocessed = await preprocessImageForDbNet(testBuffer, { maxSideLen: 960 });

      expect(preprocessed.srcWidth).toBe(200);
      expect(preprocessed.srcHeight).toBe(300);
      expect(preprocessed.targetWidth % 32).toBe(0);
      expect(preprocessed.targetHeight % 32).toBe(0);

      const tensor = preprocessed.tensor;
      expect(tensor.type).toBe('float32');
      expect(tensor.dims).toEqual([1, 3, preprocessed.targetHeight, preprocessed.targetWidth]);

      const data = tensor.data as Float32Array;
      expect(data.length).toBe(3 * preprocessed.targetWidth * preprocessed.targetHeight);
      // Normalized values should be valid numbers
      expect(Number.isFinite(data[0])).toBe(true);
      expect(Number.isFinite(data[preprocessed.targetWidth * preprocessed.targetHeight])).toBe(
        true
      );
    });

    it('should throw MaskraError with ERR_IMAGE_DECODE_FAILED on corrupt buffer', async () => {
      const corruptBuffer = Buffer.from('not-a-valid-image');

      await expect(preprocessImageForDbNet(corruptBuffer)).rejects.toThrowError(MaskraError);

      try {
        await preprocessImageForDbNet(corruptBuffer);
      } catch (err) {
        expect(err).toBeInstanceOf(MaskraError);
        const maskraErr = err as MaskraError;
        expect(maskraErr.code).toBe(MaskraErrorCode.ERR_IMAGE_DECODE_FAILED);
        expect(maskraErr.stage).toBe('DECODE');
      }
    });
  });
});
