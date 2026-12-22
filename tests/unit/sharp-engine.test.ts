/**
 * WP-111.4 Penetration Tests for Information Leakage & Irreversible Masking
 * Formally binds and verifies TC-303, TC-304, TC-308 and EXIF metadata stripping.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import sharp from 'sharp';
import { SharpMaskRenderer } from '../../src/core/renderer/sharp_renderer.js';
import { PiiEntityType } from '../../src/core/types/pii.js';
import type { RedactionMask } from '../../src/core/types/pii.js';

describe('WP-111.4 Penetration & Anti-Deconvolution Tests [TC-303, TC-304, TC-308]', () => {
  let renderer: SharpMaskRenderer;

  beforeEach(() => {
    renderer = new SharpMaskRenderer({
      concurrency: 2,
      simd: true,
      cacheMemoryLimitMB: 50,
      blurSigma: 15,
      pixelateScale: 10,
    });
  });

  describe('TC-303: Solid Black Box Physical Overwrite & Sharpening Immunity', () => {
    it('should resist unsharp masking, edge convolution, and high-pass boost', async () => {
      const width = 100;
      const height = 100;

      // Create an image with simulated high-contrast text lines
      const canvas = Buffer.alloc(width * height * 3, 255);
      // Draw text strokes (1-pixel lines representing characters)
      for (let y = 30; y < 70; y += 4) {
        for (let x = 20; x < 80; x++) {
          if (x % 3 !== 0) {
            const idx = (y * width + x) * 3;
            canvas[idx] = 10;
            canvas[idx + 1] = 10;
            canvas[idx + 2] = 10;
          }
        }
      }

      const inputImage = await sharp(canvas, { raw: { width, height, channels: 3 } })
        .png()
        .toBuffer();

      const mask: RedactionMask = {
        targetBox: { left: 20, top: 30, width: 60, height: 40 },
        entityType: PiiEntityType.ID_CARD,
        strategy: 'black_box',
        padding: 0,
      };

      const redacted = await renderer.render(inputImage, [mask], 'png');

      // Adversarial Attack: Apply aggressive unsharp mask and edge-detection convolution
      const attacked = await sharp(redacted)
        .sharpen({ sigma: 5, m1: 10, m2: 20 })
        .recomb([
          [2, 0, 0],
          [0, 2, 0],
          [0, 0, 2],
        ])
        .raw()
        .toBuffer();

      const meta = await sharp(redacted).metadata();
      const channels = meta.channels ?? 4;

      // Inside the redacted region (left: 20..80, top: 30..70)
      for (let y = 35; y < 65; y++) {
        for (let x = 25; x < 75; x++) {
          const offset = (y * width + x) * channels;
          expect(attacked[offset]).toBe(0);
          expect(attacked[offset + 1]).toBe(0);
          expect(attacked[offset + 2]).toBe(0);
        }
      }
    });
  });

  describe('TC-304: Irreversible Mosaic Downsampling & Stroke Annihilation', () => {
    it('should destroy fine character strokes through irreversible local mean downsampling', async () => {
      const width = 100;
      const height = 100;

      // Create an image with 1-pixel high frequency text patterns
      const rawText = Buffer.alloc(width * height * 3, 255);
      for (let y = 20; y < 80; y++) {
        for (let x = 20; x < 80; x++) {
          if ((x + y) % 2 === 0) {
            const idx = (y * width + x) * 3;
            rawText[idx] = 0;
            rawText[idx + 1] = 0;
            rawText[idx + 2] = 0;
          }
        }
      }

      const input = await sharp(rawText, { raw: { width, height, channels: 3 } })
        .png()
        .toBuffer();

      const mask: RedactionMask = {
        targetBox: { left: 20, top: 20, width: 60, height: 60 },
        entityType: PiiEntityType.PHONE,
        strategy: 'pixelate',
        padding: 0,
      };

      const redacted = await renderer.render(input, [mask], 'png');
      const raw = await sharp(redacted).raw().toBuffer();
      const meta = await sharp(redacted).metadata();
      const channels = meta.channels ?? 4;

      // Within each 10x10 block, all pixels must be completely uniform (variance = 0)
      // Test the block from x: 30..39, y: 30..39
      const blockPixels: number[] = [];
      for (let y = 30; y < 40; y++) {
        for (let x = 30; x < 40; x++) {
          const offset = (y * width + x) * channels;
          blockPixels.push(raw[offset]!);
        }
      }

      const firstVal = blockPixels[0]!;
      // All pixels in the mosaic block must have exactly identical value
      expect(blockPixels.every((p) => p === firstVal)).toBe(true);

      // The original alternating 0 and 255 frequencies have been collapsed into average ~127
      expect(firstVal).toBeGreaterThanOrEqual(100);
      expect(firstVal).toBeLessThanOrEqual(155);
    });
  });

  describe('TC-308: Anti-Deconvolution & Gaussian Spatial Entropy Dissipation', () => {
    it('should resist blind deconvolution and high-frequency edge reconstruction', async () => {
      const width = 120;
      const height = 120;

      // High-contrast localized feature (e.g. sharp text stroke)
      const raw = Buffer.alloc(width * height * 3, 255);
      // Draw sharp black vertical line at x = 60, y = 30..90
      for (let y = 30; y < 90; y++) {
        for (let x = 58; x <= 62; x++) {
          const idx = (y * width + x) * 3;
          raw[idx] = 0;
          raw[idx + 1] = 0;
          raw[idx + 2] = 0;
        }
      }

      const input = await sharp(raw, { raw: { width, height, channels: 3 } })
        .png()
        .toBuffer();

      const mask: RedactionMask = {
        targetBox: { left: 40, top: 30, width: 40, height: 60 },
        entityType: PiiEntityType.CORP_BANK_ACCOUNT,
        strategy: 'blur',
        padding: 0,
      };

      const redacted = await renderer.render(input, [mask], 'png');

      // Attempt blind deconvolution sharpening attack using Laplacian kernel
      const attacked = await sharp(redacted)
        .convolve({
          width: 3,
          height: 3,
          kernel: [0, -1, 0, -1, 5, -1, 0, -1, 0], // Sharpening convolution
        })
        .raw()
        .toBuffer();

      const meta = await sharp(redacted).metadata();
      const channels = meta.channels ?? 4;

      // At x = 60 (where original black line was 0), verify that pixel is smoothed and cannot recover 0
      const centerOffset = (60 * width + 60) * channels;
      // Because blur with sigma 15 dispersed energy across 40px width,
      // the value at the center cannot fall below 150 even under sharpening
      expect(attacked[centerOffset]).toBeGreaterThan(150);
    });
  });

  describe('TC-307: Total EXIF/IPTC/XMP Metadata Scrubbing Compliance', () => {
    it('should scrub all GPS and device metadata without trace', async () => {
      // Create image with EXIF metadata
      const imageWithExif = await sharp({
        create: {
          width: 50,
          height: 50,
          channels: 3,
          background: { r: 255, g: 255, b: 255 },
        },
      })
        .jpeg({ quality: 80 })
        .withMetadata({
          exif: {
            IFD0: {
              Make: 'Confidential Scanner Inc',
              Model: 'Secret Model 007',
            },
          },
        })
        .toBuffer();

      const preMeta = await sharp(imageWithExif).metadata();
      expect(preMeta.exif).toBeDefined();

      const sanitized = await renderer.render(imageWithExif, []);
      const postMeta = await sharp(sanitized).metadata();

      expect(postMeta.exif).toBeUndefined();
      expect(postMeta.icc).toBeUndefined();
      expect(postMeta.iptc).toBeUndefined();
      expect(postMeta.xmp).toBeUndefined();

      // Raw byte-level string scan for embedded metadata strings
      expect(sanitized.includes(Buffer.from('Confidential Scanner'))).toBe(false);
      expect(sanitized.includes(Buffer.from('Secret Model 007'))).toBe(false);
    });
  });
});
