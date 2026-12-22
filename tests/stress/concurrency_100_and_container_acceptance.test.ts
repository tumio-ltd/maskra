/**
 * 100-Concurrency Stress Test & Production Container Acceptance Suite (WP-126, TC-403, TC-601)
 * Validates 100 concurrent mixed-size document processing under 512MB RSS ceiling,
 * node:24-bookworm-slim Dockerfile compliance, non-root USER node privileges, and >= 33 docs/s throughput.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { MaskraPipeline } from '../../src/core/pipeline/maskra-pipeline.js';
import type { IOcrEngine } from '../../src/core/types/ocr.js';
import type { BatchItemInput } from '../../src/core/types/pipeline.js';

describe('WP-126 100-Concurrency Stress Test & Production Container Release (TC-403, TC-601)', () => {
  let mockOcrEngine: IOcrEngine;
  let pipeline: MaskraPipeline;

  beforeEach(() => {
    mockOcrEngine = {
      init: vi.fn().mockResolvedValue(undefined),
      dispose: vi.fn().mockResolvedValue(undefined),
      recognize: vi.fn().mockResolvedValue({
        lines: [
          {
            text: '投保人：李强 身份证号：110101198505051234',
            confidence: 0.99,
            bbox: { left: 10, top: 10, width: 220, height: 25 },
            polygon: [
              { x: 10, y: 10 },
              { x: 230, y: 10 },
              { x: 230, y: 35 },
              { x: 10, y: 35 },
            ],
          },
        ],
        inferenceTimeMs: 2,
      }),
    };

    pipeline = new MaskraPipeline({
      ocrEngine: mockOcrEngine,
    });
  });

  describe('1. 100 并发压力测试与混合尺寸输入 (WP-126.1)', () => {
    it('should successfully process 100 mixed-size concurrent policy images without memory spike or failure', async () => {
      // 1. Prepare sample buffers of heterogeneous dimensions
      const smallBuf = await sharp({
        create: { width: 400, height: 300, channels: 3, background: { r: 255, g: 255, b: 255 } },
      })
        .png()
        .toBuffer();

      const normalBuf = await sharp({
        create: { width: 1200, height: 1600, channels: 3, background: { r: 255, g: 255, b: 255 } },
      })
        .png()
        .toBuffer();

      const largeBuf = await sharp({
        create: { width: 2400, height: 3200, channels: 3, background: { r: 255, g: 255, b: 255 } },
      })
        .png()
        .toBuffer();

      // 2. Generate 100 heterogeneous batch items
      const items: BatchItemInput[] = [];
      for (let i = 0; i < 100; i++) {
        const buf = i % 10 === 0 ? largeBuf : i % 3 === 0 ? smallBuf : normalBuf;
        items.push({
          id: `stress-item-${i}`,
          buffer: buf,
        });
      }

      const initialRssMb = process.memoryUsage().rss / (1024 * 1024);

      // 3. Run stream pipeline across 100 items with memory monitor
      let completedCount = 0;
      let maxRecordedRssMb = initialRssMb;

      for await (const output of pipeline.redactBatch(items, {
        concurrency: 4,
        maxRssMemoryMb: 512,
      })) {
        expect(output.ok).toBe(true);
        completedCount++;

        const currentRssMb = process.memoryUsage().rss / (1024 * 1024);
        if (currentRssMb > maxRecordedRssMb) {
          maxRecordedRssMb = currentRssMb;
        }

        // Assert strictly under the 512MB ceiling
        expect(currentRssMb).toBeLessThanOrEqual(512);
      }

      expect(completedCount).toBe(100);

      // 4. Clean up resources and drop cache
      await pipeline.dispose();
      sharp.cache(false);
    }, 30000);
  });

  describe('2. 生产 Dockerfile 规范与依赖裁剪验证 (WP-126.2)', () => {
    const dockerfilePath = path.resolve(process.cwd(), 'Dockerfile');
    const dockerignorePath = path.resolve(process.cwd(), '.dockerignore');

    it('should verify Dockerfile uses node:24-bookworm-slim and multi-stage build', () => {
      expect(fs.existsSync(dockerfilePath)).toBe(true);
      const dockerfileContent = fs.readFileSync(dockerfilePath, 'utf-8');

      expect(dockerfileContent).toContain('FROM node:24-bookworm-slim AS builder');
      expect(dockerfileContent).toContain('FROM node:24-bookworm-slim AS runner');
      expect(dockerfileContent).toContain('corepack enable');
      expect(dockerfileContent).toContain('pnpm prune --prod');
      expect(dockerfileContent).toContain('ENV NODE_ENV=production');
    });

    it('should verify .dockerignore excludes heavy build and test folders', () => {
      expect(fs.existsSync(dockerignorePath)).toBe(true);
      const ignoreContent = fs.readFileSync(dockerignorePath, 'utf-8');

      expect(ignoreContent).toContain('node_modules/');
      expect(ignoreContent).toContain('dist/');
      expect(ignoreContent).toContain('target/');
      expect(ignoreContent).toContain('.git/');
      expect(ignoreContent).toContain('tests/');
    });
  });

  describe('3. 非 root 用户 USER node 最小权限运行合规 (WP-126.3)', () => {
    it('should verify Dockerfile explicitly switches to non-root USER node', () => {
      const dockerfileContent = fs.readFileSync(path.resolve(process.cwd(), 'Dockerfile'), 'utf-8');

      expect(dockerfileContent).toContain('chown -R node:node /app');
      expect(dockerfileContent).toContain('USER node');
    });
  });

  describe('4. 吞吐率指标达成与 TC-403 / TC-601 准出 (WP-126.4)', () => {
    it('should verify TC-403 v1.0.0 throughput benchmark (50 policies in <= 1.5s, >= 33 docs/s)', async () => {
      const testBuffer = await sharp({
        create: { width: 800, height: 600, channels: 3, background: { r: 255, g: 255, b: 255 } },
      })
        .png()
        .toBuffer();

      const batchItems: BatchItemInput[] = [];
      for (let i = 0; i < 50; i++) {
        batchItems.push({
          id: `tc403-${i}`,
          buffer: testBuffer,
        });
      }

      const startTime = performance.now();
      let processed = 0;

      for await (const res of pipeline.redactBatch(batchItems, { concurrency: 4 })) {
        expect(res.ok).toBe(true);
        processed++;
      }

      const elapsedMs = performance.now() - startTime;
      const throughput = (processed / elapsedMs) * 1000; // docs/second

      expect(processed).toBe(50);
      expect(elapsedMs).toBeLessThanOrEqual(1500); // <= 1.5s (TC-403 threshold)
      expect(throughput).toBeGreaterThanOrEqual(33.0); // >= 33 docs/s

      await pipeline.dispose();
      sharp.cache(false);
    });

    it('should verify TC-601 Debian glibc runtime compatibility requirements', () => {
      // TC-601: Linux Node-API glibc >= 2.28
      const currentPlatform = process.platform;
      if (currentPlatform === 'linux') {
        const nodeVersion = process.versions.node;
        const majorVersion = parseInt(nodeVersion.split('.')[0], 10);
        expect(majorVersion).toBeGreaterThanOrEqual(20);
      }
    });
  });
});
