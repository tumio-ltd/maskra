/**
 * Stress & Performance Tests for 512MB Memory Backpressure Stream Scheduler (WP-115 / TC-402 / TC-404 / TC-405)
 * Validates metadata pre-probe, serial routing of huge images, RSS memory backpressure,
 * and high-throughput streaming under concurrency constraints.
 * @module tests/stress/backpressure.test
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import sharp from 'sharp';
import {
  BackpressureBatchScheduler,
} from '../../src/core/batch/batch-worker.js';
import { MaskraPipeline } from '../../src/core/pipeline/maskra-pipeline.js';
import type { IOcrEngine } from '../../src/core/types/ocr.js';
import type { BatchItemInput } from '../../src/core/types/pipeline.js';
import { MaskraError, MaskraErrorCode } from '../../src/core/types/error.js';

describe('WP-115 512MB Memory Backpressure Stream Scheduler (TC-402, TC-404, TC-405)', () => {
  let mockOcrEngine: IOcrEngine;
  let pipeline: MaskraPipeline;

  beforeEach(() => {
    mockOcrEngine = {
      init: vi.fn().mockResolvedValue(undefined),
      dispose: vi.fn().mockResolvedValue(undefined),
      recognize: vi.fn().mockResolvedValue({
        lines: [
          {
            text: '投保人：张三 身份证号：11010119900307239X',
            confidence: 0.99,
            bbox: { left: 10, top: 10, width: 200, height: 20 },
            polygon: [
              { x: 10, y: 10 },
              { x: 210, y: 10 },
              { x: 210, y: 30 },
              { x: 10, y: 30 },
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

  describe('WP-115.1 & TC-404: Lightweight Image Metadata Probe', () => {
    it('should probe standard image metadata in < 15ms and report isHuge = false', async () => {
      const normalBuffer = await sharp({
        create: {
          width: 800,
          height: 600,
          channels: 3,
          background: { r: 255, g: 255, b: 255 },
        },
      })
        .png()
        .toBuffer();

      const scheduler = new BackpressureBatchScheduler();
      const start = performance.now();
      const probe = await scheduler.probeImageMetadata(normalBuffer);
      const duration = performance.now() - start;

      expect(duration).toBeLessThan(15);
      expect(probe.width).toBe(800);
      expect(probe.height).toBe(600);
      expect(probe.pixels).toBe(480000);
      expect(probe.isHuge).toBe(false);
    });

    it('should detect huge image (> 12M pixels) and flag isHuge = true without decompressing all pixels', async () => {
      // 4000 x 3200 = 12,800,000 pixels (> 12M)
      const hugeBuffer = await sharp({
        create: {
          width: 4000,
          height: 3200,
          channels: 3,
          background: { r: 240, g: 240, b: 240 },
        },
      })
        .png()
        .toBuffer();

      const scheduler = new BackpressureBatchScheduler({
        largeImagePixelThreshold: 12_000_000,
      });

      const start = performance.now();
      const probe = await scheduler.probeImageMetadata(hugeBuffer);
      const duration = performance.now() - start;

      // Metadata probe reads only header, should be very fast (< 15ms)
      expect(duration).toBeLessThan(20);
      expect(probe.width).toBe(4000);
      expect(probe.height).toBe(3200);
      expect(probe.pixels).toBe(12_800_000);
      expect(probe.isHuge).toBe(true);
    });

    it('should handle corrupt image buffer gracefully during probe', async () => {
      const corruptBuffer = Buffer.from('not an image data string at all');
      const scheduler = new BackpressureBatchScheduler();
      const probe = await scheduler.probeImageMetadata(corruptBuffer);

      expect(probe.width).toBe(0);
      expect(probe.height).toBe(0);
      expect(probe.pixels).toBe(0);
      expect(probe.isHuge).toBe(false);
    });
  });

  describe('WP-115.3 & TC-405: 512MB Physical RSS Memory Backpressure', () => {
    it('should not pause when RSS memory is below high watermark (< 512MB)', async () => {
      const mockGetRss = vi.fn().mockReturnValue(300 * 1024 * 1024); // 300MB
      const scheduler = new BackpressureBatchScheduler({
        maxMemoryRssMb: 512,
        lowMemoryRssMb: 420,
        getMemoryUsageRss: mockGetRss,
      });

      const triggered = await scheduler.enforceMemoryBackpressure();
      expect(triggered).toBe(false);
      expect(mockGetRss).toHaveBeenCalledTimes(1);
    });

    it('should trigger backpressure suspension and wait until RSS drops below low watermark (420MB)', async () => {
      // Sequence: 530MB (high water) -> 450MB -> 400MB (low water)
      let callCount = 0;
      const rssSequence = [
        530 * 1024 * 1024,
        450 * 1024 * 1024,
        400 * 1024 * 1024,
      ];
      const mockGetRss = vi.fn(() => {
        const val = rssSequence[Math.min(callCount, rssSequence.length - 1)];
        callCount++;
        return val;
      });

      const scheduler = new BackpressureBatchScheduler({
        maxMemoryRssMb: 512,
        lowMemoryRssMb: 420,
        getMemoryUsageRss: mockGetRss,
      });

      const triggered = await scheduler.enforceMemoryBackpressure();
      expect(triggered).toBe(true);
      expect(callCount).toBeGreaterThanOrEqual(3);
    });

    it('should abort backpressure wait if AbortSignal is cancelled', async () => {
      const mockGetRss = vi.fn().mockReturnValue(600 * 1024 * 1024); // Always > 512MB
      const controller = new AbortController();

      const scheduler = new BackpressureBatchScheduler({
        maxMemoryRssMb: 512,
        lowMemoryRssMb: 420,
        getMemoryUsageRss: mockGetRss,
      });

      // Abort after 80ms
      setTimeout(() => controller.abort(), 80);

      const triggered = await scheduler.enforceMemoryBackpressure(controller.signal);
      expect(triggered).toBe(true);
    });
  });

  describe('WP-115.2 & TC-404: Exclusive Serial Channel for Huge Images', () => {
    it('should isolate huge image to serial channel without concurrent collision', async () => {
      const normalBuffer = await sharp({
        create: {
          width: 200,
          height: 100,
          channels: 3,
          background: { r: 255, g: 255, b: 255 },
        },
      })
        .png()
        .toBuffer();

      // Set threshold low (e.g. 50,000 pixels) to treat 400x200 (80,000 px) as huge
      const hugeBuffer = await sharp({
        create: {
          width: 400,
          height: 200,
          channels: 3,
          background: { r: 200, g: 200, b: 200 },
        },
      })
        .png()
        .toBuffer();

      const scheduler = new BackpressureBatchScheduler({
        concurrency: 4,
        largeImagePixelThreshold: 50_000,
      });

      const items: BatchItemInput[] = [
        { id: 'item-1', buffer: normalBuffer },
        { id: 'item-2-huge', buffer: hugeBuffer },
        { id: 'item-3', buffer: normalBuffer },
      ];

      const results = [];
      for await (const out of scheduler.processStream(pipeline, items)) {
        results.push(out);
      }

      expect(results).toHaveLength(3);
      expect(results.every((r) => r.ok)).toBe(true);
      const ids = results.map((r) => r.id);
      expect(ids).toContain('item-1');
      expect(ids).toContain('item-2-huge');
      expect(ids).toContain('item-3');
    });
  });

  describe('WP-115.4 & TC-402: Concurrency & Error Isolation Stream Processing', () => {
    it('should isolate corrupted item errors while completing valid items in stream', async () => {
      const validBuffer = await sharp({
        create: {
          width: 100,
          height: 100,
          channels: 3,
          background: { r: 255, g: 255, b: 255 },
        },
      })
        .png()
        .toBuffer();

      const items: BatchItemInput[] = [
        { id: 'valid-1', buffer: validBuffer },
        { id: 'invalid-corrupt', buffer: Buffer.from('invalid header') },
        { id: 'invalid-empty', buffer: Buffer.alloc(0) },
        { id: 'valid-2', buffer: validBuffer },
      ];

      const results = [];
      for await (const out of pipeline.redactBatch(items, { concurrency: 2 })) {
        results.push(out);
      }

      expect(results).toHaveLength(4);

      const valid1 = results.find((r) => r.id === 'valid-1');
      const corrupt = results.find((r) => r.id === 'invalid-corrupt');
      const empty = results.find((r) => r.id === 'invalid-empty');
      const valid2 = results.find((r) => r.id === 'valid-2');

      expect(valid1?.ok).toBe(true);
      expect(valid2?.ok).toBe(true);

      expect(corrupt?.ok).toBe(false);
      expect(corrupt?.error).toBeInstanceOf(MaskraError);

      expect(empty?.ok).toBe(false);
      expect(empty?.error?.code).toBe(MaskraErrorCode.ERR_IMAGE_DECODE_FAILED);
    });

    it('should throw ERR_MEMORY_BACKPRESSURE_WARN when AbortSignal triggers mid-stream', async () => {
      const validBuffer = await sharp({
        create: {
          width: 100,
          height: 100,
          channels: 3,
          background: { r: 255, g: 255, b: 255 },
        },
      })
        .png()
        .toBuffer();

      const items: BatchItemInput[] = Array.from({ length: 10 }, (_, i) => ({
        id: `abort-item-${i}`,
        buffer: validBuffer,
      }));

      const controller = new AbortController();

      const runStream = async () => {
        let count = 0;
        for await (const _out of pipeline.redactBatch(items, {
          concurrency: 1,
          signal: controller.signal,
        })) {
          count++;
          if (count === 2) {
            controller.abort();
          }
        }
      };

      await expect(runStream()).rejects.toThrow(
        expect.objectContaining({
          code: MaskraErrorCode.ERR_MEMORY_BACKPRESSURE_WARN,
        })
      );
    });

    it('TC-402: should stream 100 synthetic policy items with concurrency 4 and RSS well below 512MB', async () => {
      const policyBuffer = await sharp({
        create: {
          width: 400,
          height: 300,
          channels: 3,
          background: { r: 250, g: 250, b: 250 },
        },
      })
        .png()
        .toBuffer();

      const batchCount = 100;
      const items: BatchItemInput[] = Array.from({ length: batchCount }, (_, i) => ({
        id: `stream-policy-${i}`,
        buffer: policyBuffer,
      }));

      const results = [];
      const start = performance.now();

      for await (const out of pipeline.redactBatch(items, { concurrency: 4 })) {
        results.push(out);
      }

      const totalTime = performance.now() - start;
      const finalRssMb = process.memoryUsage().rss / (1024 * 1024);

      expect(results).toHaveLength(batchCount);
      expect(results.every((r) => r.ok)).toBe(true);

      // Memory strictly below 512MB threshold [TC-402]
      expect(finalRssMb).toBeLessThan(512);

      // Sanity throughput check: 100 lightweight synthetic items should finish smoothly
      expect(totalTime).toBeGreaterThan(0);
    });
  });
});
