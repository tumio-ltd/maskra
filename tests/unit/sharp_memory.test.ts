/**
 * WP-111.3 libvips Native Memory Pool Control & Cleanup Tests [RSK-12]
 */

import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { SharpMaskRenderer } from '../../src/core/renderer/sharp_renderer.js';
import { PiiEntityType } from '../../src/core/types/pii.js';
import type { RedactionMask } from '../../src/core/types/pii.js';

describe('WP-111.3 Memory Pool Control & Cleanup [RSK-12]', () => {
  it('should initialize with custom cache limit and report memory usage', () => {
    const renderer = new SharpMaskRenderer({
      cacheMemoryLimitMB: 40,
      concurrency: 2,
    });

    const mem = renderer.getMemoryUsage();
    expect(mem.memory.max).toBe(40);
    expect(mem.files.max).toBe(0);
    expect(mem.items.max).toBe(100);

    renderer.dispose();
  });

  it('should purge memory and restore limits on purgeMemory()', () => {
    const renderer = new SharpMaskRenderer({
      cacheMemoryLimitMB: 50,
    });

    renderer.purgeMemory();
    const mem = renderer.getMemoryUsage();
    expect(mem.memory.max).toBe(50);
    expect(mem.files.max).toBe(0);

    renderer.dispose();
  });

  it('should zero out cache on dispose()', () => {
    const renderer = new SharpMaskRenderer();
    renderer.dispose();

    const mem = sharp.cache();
    expect(mem.memory.max).toBe(0);
    expect(mem.files.max).toBe(0);
    expect(mem.items.max).toBe(0);
  });

  it('should automatically purge memory when autoPurgeCache is enabled', async () => {
    const renderer = new SharpMaskRenderer({
      autoPurgeCache: true,
      cacheMemoryLimitMB: 30,
    });

    const testImg = await sharp({
      create: {
        width: 100,
        height: 100,
        channels: 3,
        background: { r: 200, g: 200, b: 200 },
      },
    })
      .png()
      .toBuffer();

    const masks: RedactionMask[] = [
      {
        targetBox: { left: 10, top: 10, width: 30, height: 30 },
        entityType: PiiEntityType.ID_CARD,
        strategy: 'black_box',
        padding: 0,
      },
    ];

    const result = await renderer.render(testImg, masks);
    expect(result.length).toBeGreaterThan(0);

    const mem = renderer.getMemoryUsage();
    expect(mem.memory.max).toBe(30);

    renderer.dispose();
  });

  it('should maintain stable bounded memory across repeated render cycles', async () => {
    const renderer = new SharpMaskRenderer({
      concurrency: 2,
      cacheMemoryLimitMB: 50,
      autoPurgeCache: false,
    });

    const img = await sharp({
      create: {
        width: 200,
        height: 200,
        channels: 3,
        background: { r: 255, g: 255, b: 255 },
      },
    })
      .png()
      .toBuffer();

    const masks: RedactionMask[] = [
      {
        targetBox: { left: 20, top: 20, width: 50, height: 20 },
        entityType: PiiEntityType.PERSON,
        strategy: 'black_box',
        padding: 0,
      },
      {
        targetBox: { left: 80, top: 20, width: 50, height: 20 },
        entityType: PiiEntityType.PHONE,
        strategy: 'pixelate',
        padding: 0,
      },
    ];

    // Render 20 consecutive passes
    for (let i = 0; i < 20; i++) {
      const out = await renderer.render(img, masks);
      expect(out.length).toBeGreaterThan(0);
    }

    const mem = renderer.getMemoryUsage();
    // Current memory must not exceed configured max of 50MB
    expect(mem.memory.current).toBeLessThanOrEqual(50 * 1024 * 1024);

    renderer.dispose();
  });
});
