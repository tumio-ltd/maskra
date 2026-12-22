import { describe, it, expect, beforeEach } from 'vitest';
import sharp from 'sharp';
import { SharpMaskRenderer, clampBox, isValidBox } from '../../src/core/renderer/sharp_renderer.js';
import { PiiEntityType } from '../../src/core/types/pii.js';
import type { RedactionMask } from '../../src/core/types/pii.js';
import type { Polygon4 } from '../../src/core/types/geometry.js';
import { MaskraError, MaskraErrorCode } from '../../src/core/types/error.js';

describe('WP-111.1 Sharp Mask Renderer Engine', () => {
  let renderer: SharpMaskRenderer;

  beforeEach(() => {
    renderer = new SharpMaskRenderer({
      concurrency: 2,
      simd: true,
      cacheMemoryLimitMB: 50,
    });
  });

  describe('clampBox', () => {
    it('should clamp normal box with padding correctly', () => {
      const box = { left: 50, top: 50, width: 20, height: 20 };
      const clamped = clampBox(box, 5, 200, 200);
      expect(clamped).toEqual({
        left: 45,
        top: 45,
        width: 30,
        height: 30,
      });
    });

    it('should clamp box overflowing left/top bounds to 0', () => {
      const box = { left: 2, top: 3, width: 20, height: 20 };
      const clamped = clampBox(box, 10, 200, 200);
      expect(clamped.left).toBe(0);
      expect(clamped.top).toBe(0);
      expect(clamped.width).toBe(32);
      expect(clamped.height).toBe(33);
    });

    it('should clamp box overflowing right/bottom bounds to image dimensions', () => {
      const box = { left: 180, top: 180, width: 30, height: 30 };
      const clamped = clampBox(box, 10, 200, 200);
      expect(clamped.left).toBe(170);
      expect(clamped.top).toBe(170);
      expect(clamped.width).toBe(30);
      expect(clamped.height).toBe(30);
    });

    it('should handle completely out-of-bounds box by returning 0 width/height', () => {
      const box = { left: 300, top: 300, width: 50, height: 50 };
      const clamped = clampBox(box, 0, 200, 200);
      expect(clamped.width).toBe(0);
      expect(clamped.height).toBe(0);
    });
  });

  describe('render error handling', () => {
    it('should throw ERR_IMAGE_DECODE_FAILED on empty or invalid buffer', async () => {
      await expect(renderer.render(Buffer.alloc(0), [])).rejects.toThrow(MaskraError);

      try {
        await renderer.render(Buffer.from('not an image'), []);
      } catch (err) {
        expect(err).toBeInstanceOf(MaskraError);
        expect((err as MaskraError).code).toBe(MaskraErrorCode.ERR_IMAGE_DECODE_FAILED);
        expect((err as MaskraError).stage).toBe('RENDERING');
      }
    });
  });

  describe('render strategies', () => {
    it('should return clean buffer with zero masks and stripped metadata', async () => {
      const testImage = await sharp({
        create: {
          width: 80,
          height: 80,
          channels: 3,
          background: { r: 255, g: 255, b: 255 },
        },
      })
        .jpeg({ quality: 90 })
        .toBuffer();

      const output = await renderer.render(testImage, []);
      expect(output).toBeInstanceOf(Buffer);
      expect(output.length).toBeGreaterThan(0);

      const meta = await sharp(output).metadata();
      expect(meta.width).toBe(80);
      expect(meta.height).toBe(80);
      expect(meta.exif).toBeUndefined();
    });

    it('should physically overwrite pixels with black_box (TC-303)', async () => {
      // Create white image 100x100
      const testImage = await sharp({
        create: {
          width: 100,
          height: 100,
          channels: 3,
          background: { r: 255, g: 255, b: 255 },
        },
      })
        .png()
        .toBuffer();

      const masks: RedactionMask[] = [
        {
          targetBox: { left: 20, top: 20, width: 40, height: 40 },
          entityType: PiiEntityType.ID_CARD,
          strategy: 'black_box',
          padding: 0,
        },
      ];

      const redacted = await renderer.render(testImage, masks, 'png');
      const raw = await sharp(redacted).raw().toBuffer();
      const meta = await sharp(redacted).metadata();
      const channels = meta.channels ?? 4;

      // Inside redacted region (left:20~60, top:20~60): center (40, 40)
      const centerOffset = (40 * 100 + 40) * channels;
      expect(raw[centerOffset]).toBe(0); // R
      expect(raw[centerOffset + 1]).toBe(0); // G
      expect(raw[centerOffset + 2]).toBe(0); // B

      // Outside redacted region (10, 10): should remain white
      const outsideOffset = (10 * 100 + 10) * channels;
      expect(raw[outsideOffset]).toBe(255); // R
      expect(raw[outsideOffset + 1]).toBe(255); // G
      expect(raw[outsideOffset + 2]).toBe(255); // B
    });

    it('should support rotated polygon black_box masking', async () => {
      const testImage = await sharp({
        create: {
          width: 100,
          height: 100,
          channels: 3,
          background: { r: 255, g: 255, b: 255 },
        },
      })
        .png()
        .toBuffer();

      const maskWithPolygon = {
        targetBox: { left: 20, top: 20, width: 60, height: 40 },
        entityType: PiiEntityType.PERSON,
        strategy: 'black_box' as const,
        padding: 0,
        polygon: [
          { x: 20, y: 20 },
          { x: 80, y: 30 },
          { x: 75, y: 60 },
          { x: 15, y: 50 },
        ] as Polygon4,
      };

      const redacted = await renderer.render(testImage, [maskWithPolygon], 'png');
      const raw = await sharp(redacted).raw().toBuffer();
      const meta = await sharp(redacted).metadata();
      const channels = meta.channels ?? 4;

      // Center of polygon roughly at (45, 40)
      const centerOffset = (40 * 100 + 45) * channels;
      expect(raw[centerOffset]).toBe(0);
      expect(raw[centerOffset + 1]).toBe(0);
      expect(raw[centerOffset + 2]).toBe(0);
    });

    it('should apply irreversible mosaic downsampling with pixelate (TC-304)', async () => {
      // Create high-contrast striped pattern: alternating black and white lines
      const patternWidth = 100;
      const patternHeight = 100;
      const rawPattern = Buffer.alloc(patternWidth * patternHeight * 3);
      for (let y = 0; y < patternHeight; y++) {
        for (let x = 0; x < patternWidth; x++) {
          const idx = (y * patternWidth + x) * 3;
          const val = (x + y) % 2 === 0 ? 255 : 0;
          rawPattern[idx] = val;
          rawPattern[idx + 1] = val;
          rawPattern[idx + 2] = val;
        }
      }

      const testImage = await sharp(rawPattern, {
        raw: { width: patternWidth, height: patternHeight, channels: 3 },
      })
        .png()
        .toBuffer();

      const masks: RedactionMask[] = [
        {
          targetBox: { left: 20, top: 20, width: 60, height: 40 },
          entityType: PiiEntityType.PHONE,
          strategy: 'pixelate',
          padding: 0,
        },
      ];

      const redacted = await renderer.render(testImage, masks, 'png');
      const raw = await sharp(redacted).raw().toBuffer();
      const meta = await sharp(redacted).metadata();
      const channels = meta.channels ?? 4;

      // In pixelated region, high-frequency alternating 0/255 pattern is averaged into middle tones
      // Check multiple adjacent pixels in a 5x5 sub-block: they should all have identical averaged values!
      const p1 = (25 * patternWidth + 25) * channels;
      const p2 = (25 * patternWidth + 26) * channels;
      expect(raw[p1]).toBe(raw[p2]);
      // Average of 0 and 255 is around 127
      expect(raw[p1]).toBeGreaterThanOrEqual(100);
      expect(raw[p1]).toBeLessThanOrEqual(155);
    });

    it('should apply spatial Gaussian blur destroying high-frequency features (TC-308)', async () => {
      // Create single high-contrast black box on white background
      const width = 100;
      const height = 100;
      const rawBuf = Buffer.alloc(width * height * 3, 255);
      // Place a stark black spot at (50, 50)
      for (let y = 45; y <= 55; y++) {
        for (let x = 45; x <= 55; x++) {
          const idx = (y * width + x) * 3;
          rawBuf[idx] = 0;
          rawBuf[idx + 1] = 0;
          rawBuf[idx + 2] = 0;
        }
      }

      const testImage = await sharp(rawBuf, {
        raw: { width, height, channels: 3 },
      })
        .png()
        .toBuffer();

      const masks: RedactionMask[] = [
        {
          targetBox: { left: 30, top: 30, width: 40, height: 40 },
          entityType: PiiEntityType.CORP_BANK_ACCOUNT,
          strategy: 'blur',
          padding: 0,
        },
      ];

      const redacted = await renderer.render(testImage, masks, 'png');
      const raw = await sharp(redacted).raw().toBuffer();
      const meta = await sharp(redacted).metadata();
      const channels = meta.channels ?? 4;

      // Due to heavy Gaussian blur (sigma >= 15), the stark center (50, 50) is smoothed out significantly
      const centerIdx = (50 * width + 50) * channels;
      expect(raw[centerIdx]).toBeGreaterThan(150); // Original was 0, now blurred with surrounding white
    });

    it('should render multiple mixed-strategy masks in a single pass', async () => {
      const testImage = await sharp({
        create: {
          width: 200,
          height: 100,
          channels: 3,
          background: { r: 255, g: 255, b: 255 },
        },
      })
        .png()
        .toBuffer();

      const masks: RedactionMask[] = [
        {
          targetBox: { left: 10, top: 10, width: 40, height: 30 },
          entityType: PiiEntityType.PERSON,
          strategy: 'black_box',
          padding: 0,
        },
        {
          targetBox: { left: 70, top: 10, width: 40, height: 30 },
          entityType: PiiEntityType.PHONE,
          strategy: 'pixelate',
          padding: 0,
        },
        {
          targetBox: { left: 130, top: 10, width: 40, height: 30 },
          entityType: PiiEntityType.CREDIT_CARD,
          strategy: 'blur',
          padding: 0,
        },
      ];

      const outJpeg = await renderer.render(testImage, masks, 'jpeg');
      const meta = await sharp(outJpeg).metadata();
      expect(meta.format).toBe('jpeg');
      expect(meta.width).toBe(200);
      expect(meta.height).toBe(100);

      const raw = await sharp(outJpeg).raw().toBuffer();
      // First box at (30, 25) must be 0 0 0
      const b1 = (25 * 200 + 30) * 3;
      expect(raw[b1]).toBe(0);
      expect(raw[b1 + 1]).toBe(0);
      expect(raw[b1 + 2]).toBe(0);
    });
  });

  describe('isValidBox assertion (DEC-11, RSK-15)', () => {
    it('should return true for valid positive finite bounding box', () => {
      expect(isValidBox({ left: 10, top: 20, width: 100, height: 50 })).toBe(true);
      expect(isValidBox({ left: 0, top: 0, width: 1, height: 1 })).toBe(true);
    });

    it('should return false for non-object or null/undefined', () => {
      expect(isValidBox(null)).toBe(false);
      expect(isValidBox(undefined)).toBe(false);
      expect(isValidBox('box')).toBe(false);
      expect(isValidBox(123)).toBe(false);
    });

    it('should return false for boxes with NaN or Infinity coordinates', () => {
      expect(isValidBox({ left: NaN, top: 20, width: 100, height: 50 })).toBe(false);
      expect(isValidBox({ left: 10, top: Infinity, width: 100, height: 50 })).toBe(false);
      expect(isValidBox({ left: 10, top: 20, width: NaN, height: 50 })).toBe(false);
      expect(isValidBox({ left: 10, top: 20, width: 100, height: -Infinity })).toBe(false);
    });

    it('should return false for zero or negative dimensions', () => {
      expect(isValidBox({ left: 10, top: 20, width: 0, height: 50 })).toBe(false);
      expect(isValidBox({ left: 10, top: 20, width: 100, height: 0 })).toBe(false);
      expect(isValidBox({ left: 10, top: 20, width: -10, height: 50 })).toBe(false);
    });
  });

  describe('renderResult accounting and TC-311 coordinate validation', () => {
    it('TC-311: should accurately track renderedCount, invalidCount, and warnings for invalid or out-of-bounds boxes', async () => {
      const testImage = await sharp({
        create: {
          width: 100,
          height: 100,
          channels: 3,
          background: { r: 255, g: 255, b: 255 },
        },
      })
        .png()
        .toBuffer();

      const masks: RedactionMask[] = [
        // 1. Valid mask
        {
          targetBox: { left: 10, top: 10, width: 20, height: 20 },
          entityType: PiiEntityType.PERSON,
          strategy: 'black_box',
          padding: 0,
        },
        // 2. NaN coordinates (tuple vs object bug)
        {
          targetBox: { left: NaN, top: 10, width: 20, height: 20 },
          entityType: PiiEntityType.ID_CARD,
          strategy: 'black_box',
          padding: 0,
        },
        // 3. Zero width
        {
          targetBox: { left: 40, top: 40, width: 0, height: 20 },
          entityType: PiiEntityType.PHONE,
          strategy: 'black_box',
          padding: 0,
        },
        // 4. Out of bounds (300, 300 on 100x100 canvas)
        {
          targetBox: { left: 300, top: 300, width: 50, height: 50 },
          entityType: PiiEntityType.USCC,
          strategy: 'black_box',
          padding: 0,
        },
      ];

      const result = await renderer.renderResult(testImage, masks, 'png');

      expect(result.redactedBuffer).toBeInstanceOf(Buffer);
      expect(result.renderedCount).toBe(1);
      expect(result.invalidCount).toBe(3);
      expect(result.warnings).toBeDefined();
      expect(result.warnings!.length).toBe(3);

      expect(result.warnings![0]).toContain('INVALID_COORDINATES_NAN');
      expect(result.warnings![1]).toContain('ZERO_OR_NEGATIVE_DIMENSION');
      expect(result.warnings![2]).toContain('OUT_OF_BOUNDS');

      // Check pixel at (20, 20) is black (from mask 1)
      const raw = await sharp(result.redactedBuffer).raw().toBuffer();
      const offset = (20 * 100 + 20) * 4;
      expect(raw[offset]).toBe(0);
      expect(raw[offset + 1]).toBe(0);
      expect(raw[offset + 2]).toBe(0);
    });
  });
});
