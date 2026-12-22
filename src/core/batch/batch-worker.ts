/**
 * 512MB Memory Backpressure Stream Scheduler and Metadata Probe (WP-115, RSK-03, TC-402, TC-404, TC-405)
 * Controls concurrency, enforces physical RSS water level boundaries,
 * isolates >12M pixel images into exclusive serial execution, and streams results via AsyncIterable.
 * @module maskra/core/batch/batch-worker
 */

import sharp from 'sharp';
import type { IMaskraPipeline, PipelineOptions } from '../types/pipeline.js';
import type { BatchItemInput, BatchItemOutput } from '../types/pipeline.js';
import { MaskraError, MaskraErrorCode } from '../types/error.js';

export interface BatchSchedulerOptions {
  /** Maximum concurrent worker tasks in the pool (default: 4) */
  concurrency?: number;
  /** High watermark memory RSS in Megabytes triggering backpressure sleep (default: 512) */
  maxMemoryRssMb?: number;
  /** Low watermark memory RSS in Megabytes for resuming from backpressure (default: 420) */
  lowMemoryRssMb?: number;
  /** Pixel count threshold for routing images to exclusive serial channel (default: 12,000,000) */
  largeImagePixelThreshold?: number;
  /** Optional cancellation signal */
  signal?: AbortSignal;
  /** Function override to mock or inspect memory usage in tests */
  getMemoryUsageRss?: () => number;
}

/**
 * 512MB Memory Backpressure Batch Scheduler
 */
export class BackpressureBatchScheduler {
  private readonly concurrency: number;
  private readonly maxMemoryBytes: number;
  private readonly lowWatermarkBytes: number;
  private readonly largeImagePixels: number;
  private readonly defaultSignal?: AbortSignal;
  private readonly getRss: () => number;

  public constructor(options?: BatchSchedulerOptions) {
    this.concurrency = Math.max(1, options?.concurrency ?? 4);
    this.maxMemoryBytes = (options?.maxMemoryRssMb ?? 512) * 1024 * 1024;
    this.lowWatermarkBytes = (options?.lowMemoryRssMb ?? 420) * 1024 * 1024;
    this.largeImagePixels = options?.largeImagePixelThreshold ?? 12_000_000;
    this.defaultSignal = options?.signal;
    this.getRss = options?.getMemoryUsageRss ?? (() => process.memoryUsage().rss);
  }

  /**
   * Probes image metadata without full pixel decompression (<2ms) (WP-115.1, TC-404).
   * Determines if the image exceeds the 12M pixel threshold (e.g. 600DPI scan).
   */
  public async probeImageMetadata(
    buffer: Buffer
  ): Promise<{ width: number; height: number; pixels: number; isHuge: boolean }> {
    try {
      const meta = await sharp(buffer).metadata();
      const width = meta.width ?? 0;
      const height = meta.height ?? 0;
      const pixels = width * height;
      const isHuge = pixels >= this.largeImagePixels;
      return { width, height, pixels, isHuge };
    } catch {
      return { width: 0, height: 0, pixels: 0, isHuge: false };
    }
  }

  /**
   * Processes a stream of items with backpressure control, concurrency limiting, and exclusive serial huge-image routing.
   * Yields BatchItemOutput as each item finishes.
   */
  public async *processStream(
    pipeline: IMaskraPipeline,
    items: AsyncIterable<BatchItemInput> | Array<BatchItemInput>,
    overrideSignal?: AbortSignal,
    pipelineOptions?: PipelineOptions
  ): AsyncIterable<BatchItemOutput> {
    const runningTasks = new Set<Promise<void>>();
    const resultsQueue: BatchItemOutput[] = [];
    const waiters: Array<() => void> = [];
    const activeSignal = overrideSignal ?? this.defaultSignal;

    const notifyWaiters = () => {
      while (waiters.length > 0) {
        const w = waiters.shift();
        if (w) w();
      }
    };

    const waitForEvent = async () => {
      if (activeSignal?.aborted) {
        throw new MaskraError(
          'Batch processing was aborted by caller signal',
          MaskraErrorCode.ERR_MEMORY_BACKPRESSURE_WARN,
          'BACKPRESSURE'
        );
      }

      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          cleanup();
          reject(
            new MaskraError(
              'Batch processing was aborted by caller signal',
              MaskraErrorCode.ERR_MEMORY_BACKPRESSURE_WARN,
              'BACKPRESSURE'
            )
          );
        };
        const onDone = () => {
          cleanup();
          resolve();
        };
        const cleanup = () => {
          activeSignal?.removeEventListener('abort', onAbort);
          const idx = waiters.indexOf(onDone);
          if (idx !== -1) waiters.splice(idx, 1);
        };

        if (activeSignal?.aborted) {
          onAbort();
          return;
        }

        activeSignal?.addEventListener('abort', onAbort);
        waiters.push(onDone);
      });
    };

    for await (const item of items) {
      // 0. Cancellation check
      if (activeSignal?.aborted) {
        throw new MaskraError(
          'Batch processing was aborted by caller signal',
          MaskraErrorCode.ERR_MEMORY_BACKPRESSURE_WARN,
          'BACKPRESSURE'
        );
      }

      // Yield any completed results
      while (resultsQueue.length > 0) {
        yield resultsQueue.shift()!;
      }

      // 1. Check physical memory RSS and pause if exceeding 512MB
      await this.enforceMemoryBackpressure(activeSignal);

      // 2. Pre-probe metadata for buffer
      let isHugeImage = false;
      let inputBuffer = item.buffer;

      if (!inputBuffer && item.filePath) {
        try {
          const fs = await import('node:fs/promises');
          inputBuffer = await fs.readFile(item.filePath);
        } catch (err) {
          yield {
            id: item.id,
            ok: false,
            error: new MaskraError(
              `Failed to read file ${item.filePath}: ${err instanceof Error ? err.message : String(err)}`,
              MaskraErrorCode.ERR_IMAGE_DECODE_FAILED,
              'DECODE'
            ),
          };
          continue;
        }
      }

      if (inputBuffer) {
        const probe = await this.probeImageMetadata(inputBuffer);
        isHugeImage = probe.isHuge;
      }

      // 3. Huge Image Serial Routing (TC-404): drain running pool before processing
      if (isHugeImage) {
        while (runningTasks.size > 0 || resultsQueue.length > 0) {
          if (resultsQueue.length > 0) {
            yield resultsQueue.shift()!;
          } else {
            await waitForEvent();
          }
        }

        // Execute huge image serially
        const hugeResult = await this.executeSingleItem(pipeline, item, inputBuffer, pipelineOptions);
        yield hugeResult;
        continue;
      }

      // 4. Concurrency slot limiting
      while (runningTasks.size >= this.concurrency) {
        if (resultsQueue.length > 0) {
          yield resultsQueue.shift()!;
        } else {
          await waitForEvent();
        }
      }

      // 5. Spawn single item task
      let cleanupTask: () => void = () => {};
      const taskPromise = (async () => {
        try {
          const result = await this.executeSingleItem(pipeline, item, inputBuffer, pipelineOptions);
          resultsQueue.push(result);
        } finally {
          cleanupTask();
          notifyWaiters();
        }
      })();

      cleanupTask = () => runningTasks.delete(taskPromise);
      runningTasks.add(taskPromise);
    }

    // 6. Drain remaining in-flight tasks and buffered results
    while (runningTasks.size > 0 || resultsQueue.length > 0) {
      if (resultsQueue.length > 0) {
        yield resultsQueue.shift()!;
      } else {
        await waitForEvent();
      }
    }
  }

  /**
   * Executes redaction for a single batch item in an isolated error channel.
   */
  private async executeSingleItem(
    pipeline: IMaskraPipeline,
    item: BatchItemInput,
    loadedBuffer?: Buffer,
    pipelineOptions?: PipelineOptions
  ): Promise<BatchItemOutput> {
    try {
      const buffer = loadedBuffer ?? item.buffer;
      if (!buffer || buffer.length === 0) {
        return {
          id: item.id,
          ok: false,
          error: new MaskraError(
            `Batch item [${item.id}] provides neither valid buffer nor accessible filePath`,
            MaskraErrorCode.ERR_IMAGE_DECODE_FAILED,
            'DECODE'
          ),
        };
      }

      const output = await pipeline.redact(buffer, pipelineOptions);
      return {
        id: item.id,
        ok: true,
        output,
      };
    } catch (err) {
      const maskraErr =
        err instanceof MaskraError
          ? err
          : new MaskraError(
              String(err),
              MaskraErrorCode.ERR_IMAGE_DECODE_FAILED,
              'BACKPRESSURE',
              { originalError: String(err) }
            );
      return {
        id: item.id,
        ok: false,
        error: maskraErr,
      };
    }
  }

  /**
   * 512MB RSS Watermark check and backpressure suspension (WP-115.3, TC-405, RSK-03).
   * Pauses iteration and invokes cache cleanup until memory falls below the low watermark.
   */
  public async enforceMemoryBackpressure(signal?: AbortSignal): Promise<boolean> {
    let rss = this.getRss();
    if (rss < this.maxMemoryBytes) {
      return false;
    }

    let triggeredBackpressure = false;
    let sleepMs = 50;

    while (rss >= this.lowWatermarkBytes) {
      triggeredBackpressure = true;
      if (signal?.aborted) {
        return true;
      }

      // Proactively clear libvips cache and trigger GC hint
      try {
        sharp.cache(false);
      } catch {
        // Safe fallback
      }

      const gc = (globalThis as unknown as { gc?: () => void }).gc;
      if (typeof gc === 'function') {
        try {
          gc();
        } catch {
          // Ignore
        }
      }

      await new Promise((resolve) => setTimeout(resolve, sleepMs));
      sleepMs = Math.min(500, Math.round(sleepMs * 1.5));
      rss = this.getRss();
    }

    return triggeredBackpressure;
  }
}
