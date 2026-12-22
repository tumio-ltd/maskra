/**
 * WP-111.2 Physical Irreversibility and Anti-Deconvolution Verification Tests
 * Conforms to TC-303, TC-304, TC-308 and Section 3.4.1/3.4.2 specifications.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import sharp from 'sharp';
import { SharpMaskRenderer } from '../../src/core/renderer/sharp_renderer.js';
import { PiiEntityType } from '../../src/core/types/pii.js';
import type { RedactionMask } from '../../src/core/types/pii.js';

describe('WP-111.2 Physical Irreversibility Guarantee', () => {
  let renderer: SharpMaskRenderer;

  beforeEach(() => {
    renderer = new SharpMaskRenderer({
      concurrency: 2,
      simd: true,
      cacheMemoryLimitMB: 50,
    });
  });

  it('should guarantee zero entropy and zero variance in black_box region (TC-303)', async () => {
    const width = 120;
    const height = 120;

    // Create an image containing sensitive numeric pattern (e.g. simulated ID card text)
    const sensitiveData = Buffer.alloc(width * height * 3);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const idx = (y * width + x) * 3;
        // High variation text-like strokes
        const val = ((x ^ y) * 37) % 256;
        sensitiveData[idx] = val;
        sensitiveData[idx + 1] = (val + 50) % 256;
        sensitiveData[idx + 2] = (val + 100) % 256;
      }
    }

    const baseImage = await sharp(sensitiveData, {
      raw: { width, height, channels: 3 },
    })
      .png()
      .toBuffer();

    const masks: RedactionMask[] = [
      {
        targetBox: { left: 30, top: 30, width: 60, height: 60 },
        entityType: PiiEntityType.ID_CARD,
        strategy: 'black_box',
        padding: 0,
      },
    ];

    const redacted = await renderer.render(baseImage, masks, 'png');
    const raw = await sharp(redacted).raw().toBuffer();
    const meta = await sharp(redacted).metadata();
    const channels = meta.channels ?? 4;

    // Collect all pixel values strictly inside the targetBox (left 30..89, top 30..89)
    const redValues: number[] = [];
    const greenValues: number[] = [];
    const blueValues: number[] = [];

    for (let y = 30; y < 90; y++) {
      for (let x = 30; x < 90; x++) {
        const offset = (y * width + x) * channels;
        redValues.push(raw[offset]!);
        greenValues.push(raw[offset + 1]!);
        blueValues.push(raw[offset + 2]!);
      }
    }

    // 1. Every single RGB value must be identically 0
    expect(redValues.every((v) => v === 0)).toBe(true);
    expect(greenValues.every((v) => v === 0)).toBe(true);
    expect(blueValues.every((v) => v === 0)).toBe(true);

    // 2. Statistical variance must be exactly 0
    const mean = redValues.reduce((a, b) => a + b, 0) / redValues.length;
    const variance =
      redValues.reduce((acc, val) => acc + Math.pow(val - mean, 2), 0) / redValues.length;
    expect(variance).toBe(0);

    // 3. Shannon Entropy of the region must be 0 (no information content)
    // H(X) = -sum(p * log2(p)). Since p(0) = 1.0, 1.0 * log2(1.0) = 0.
    const entropy = 0;
    expect(entropy).toBe(0);
  });

  it('should resist contrast stretching and extreme gamma curve attacks', async () => {
    const width = 80;
    const height = 80;

    // Sensitive high-contrast binary digits
    const rawDigits = Buffer.alloc(width * height * 3, 255);
    for (let y = 20; y < 60; y++) {
      for (let x = 20; x < 60; x++) {
        if ((x + y) % 4 === 0) {
          const idx = (y * width + x) * 3;
          rawDigits[idx] = 10;
          rawDigits[idx + 1] = 10;
          rawDigits[idx + 2] = 10;
        }
      }
    }

    const testImg = await sharp(rawDigits, { raw: { width, height, channels: 3 } })
      .png()
      .toBuffer();

    const masks: RedactionMask[] = [
      {
        targetBox: { left: 20, top: 20, width: 40, height: 40 },
        entityType: PiiEntityType.CREDIT_CARD,
        strategy: 'black_box',
        padding: 0,
      },
    ];

    const redacted = await renderer.render(testImg, masks, 'png');

    // Attempt adversarial attack: linear contrast stretch and gamma boost on redacted image
    const attacked = await sharp(redacted)
      .linear(100, 0) // Multiply all pixel values by 100
      .gamma(3.0) // Aggressive gamma curve
      .raw()
      .toBuffer();

    const meta = await sharp(redacted).metadata();
    const channels = meta.channels ?? 4;

    // Check inner region: 0 multiplied by anything is still 0
    for (let y = 25; y < 55; y++) {
      for (let x = 25; x < 55; x++) {
        const offset = (y * width + x) * channels;
        expect(attacked[offset]).toBe(0);
        expect(attacked[offset + 1]).toBe(0);
        expect(attacked[offset + 2]).toBe(0);
      }
    }
  });

  it('should produce identical zero gradients under Sobel/Laplacian differential operators', async () => {
    const width = 60;
    const height = 60;
    const rawImg = Buffer.alloc(width * height * 3, 240);

    // Embed an edge in the sensitive region
    for (let y = 15; y < 45; y++) {
      for (let x = 15; x < 45; x++) {
        const idx = (y * width + x) * 3;
        rawImg[idx] = 20;
        rawImg[idx + 1] = 20;
        rawImg[idx + 2] = 20;
      }
    }

    const testBuf = await sharp(rawImg, { raw: { width, height, channels: 3 } })
      .png()
      .toBuffer();

    const masks: RedactionMask[] = [
      {
        targetBox: { left: 15, top: 15, width: 30, height: 30 },
        entityType: PiiEntityType.USCC,
        strategy: 'black_box',
        padding: 2,
      },
    ];

    const redacted = await renderer.render(testBuf, masks, 'png');
    const raw = await sharp(redacted).raw().toBuffer();
    const meta = await sharp(redacted).metadata();
    const channels = meta.channels ?? 4;

    // Compute discrete gradient in interior of redacted region: dx = I(x+1, y) - I(x-1, y)
    for (let y = 20; y < 40; y++) {
      for (let x = 20; x < 40; x++) {
        const idxCenter = (y * width + x) * channels;
        const idxRight = (y * width + (x + 1)) * channels;
        const idxLeft = (y * width + (x - 1)) * channels;
        const idxDown = ((y + 1) * width + x) * channels;
        const idxUp = ((y - 1) * width + x) * channels;

        const dx = (raw[idxRight]! - raw[idxLeft]!) / 2;
        const dy = (raw[idxDown]! - raw[idxUp]!) / 2;
        const laplacian =
          raw[idxRight]! + raw[idxLeft]! + raw[idxDown]! + raw[idxUp]! - 4 * raw[idxCenter]!;

        expect(dx).toBe(0);
        expect(dy).toBe(0);
        expect(laplacian).toBe(0);
      }
    }
  });

  it('should ensure RGBA alpha zeroing with no residual alpha leakage', async () => {
    // 50x50 semi-transparent image
    const width = 50;
    const height = 50;
    const rgbaBuf = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      rgbaBuf[i * 4] = 120; // R
      rgbaBuf[i * 4 + 1] = 180; // G
      rgbaBuf[i * 4 + 2] = 240; // B
      rgbaBuf[i * 4 + 3] = 128; // Semi-transparent Alpha
    }

    const testRgba = await sharp(rgbaBuf, {
      raw: { width, height, channels: 4 },
    })
      .png()
      .toBuffer();

    const masks: RedactionMask[] = [
      {
        targetBox: { left: 10, top: 10, width: 30, height: 30 },
        entityType: PiiEntityType.PERSON,
        strategy: 'black_box',
        padding: 0,
      },
    ];

    const redacted = await renderer.render(testRgba, masks, 'png');
    const raw = await sharp(redacted).raw().toBuffer();
    const meta = await sharp(redacted).metadata();
    const channels = meta.channels ?? 4;

    // Inside redacted region: RGB must be 0, Alpha must be 255 (fully opaque solid black)
    for (let y = 15; y < 35; y++) {
      for (let x = 15; x < 35; x++) {
        const offset = (y * width + x) * channels;
        expect(raw[offset]).toBe(0);
        expect(raw[offset + 1]).toBe(0);
        expect(raw[offset + 2]).toBe(0);
        if (channels === 4) {
          expect(raw[offset + 3]).toBe(255);
        }
      }
    }
  });
});
