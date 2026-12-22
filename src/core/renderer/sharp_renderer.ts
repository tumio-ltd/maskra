/**
 * Sharp High-Performance Native Masking and Irreversible Overwrite Engine
 * @module maskra/core/renderer/sharp_renderer
 */

import sharp, { type Metadata, type OverlayOptions, type CacheResult, type Sharp } from 'sharp';
import type { IMaskRenderer, RedactionMask, MaskStrategy, RenderResult } from '../types/pii.js';
import type { BoundingBox, Polygon4, Point2D } from '../types/geometry.js';
import { MaskraError, MaskraErrorCode } from '../types/error.js';

/** Options for configuring the SharpMaskRenderer */
export interface SharpRendererOptions {
  /** Concurrency thread pool limit for sharp (defaults to 2 to prevent CPU contention with ORT) */
  concurrency?: number;
  /** SIMD hardware acceleration enabled (defaults to true) */
  simd?: boolean;
  /** Default mask strategy when not explicitly defined on RedactionMask (defaults to 'black_box') */
  defaultStrategy?: MaskStrategy;
  /** Downsample scale divisor for pixelate strategy (defaults to 10) */
  pixelateScale?: number;
  /** Gaussian blur sigma for blur strategy (defaults to 15, conforming to TC-308) */
  blurSigma?: number;
  /** Automatically purge libvips memory pool after each render pass (defaults to false) */
  autoPurgeCache?: boolean;
  /** Cache memory limit in megabytes (defaults to 50MB conforming to Section 3.4.1) */
  cacheMemoryLimitMB?: number;
  /** Explicitly retain EXIF/IPTC metadata (defaults to false: all metadata scrubbed) */
  keepMetadata?: boolean;
}

/** Clamped pixel coordinates ready for libvips execution */
export interface ClampedBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Assert whether a bounding box has valid finite coordinates and positive dimensions.
 * Guards against NaN, Infinity, negative dimensions, or missing fields (DEC-11, RSK-15).
 */
export function isValidBox(box: unknown): box is BoundingBox {
  if (!box || typeof box !== 'object') {
    return false;
  }
  const b = box as Record<string, unknown>;
  return (
    typeof b.left === 'number' &&
    Number.isFinite(b.left) &&
    typeof b.top === 'number' &&
    Number.isFinite(b.top) &&
    typeof b.width === 'number' &&
    Number.isFinite(b.width) &&
    b.width > 0 &&
    typeof b.height === 'number' &&
    Number.isFinite(b.height) &&
    b.height > 0
  );
}

/**
 * Clamp a bounding box with safety padding within image boundaries.
 */
export function clampBox(
  box: BoundingBox,
  padding: number,
  imgWidth: number,
  imgHeight: number
): ClampedBox {
  const pad = Number.isFinite(padding) ? Math.max(0, padding) : 0;
  const rawLeft = Math.floor((box?.left ?? 0) - pad);
  const rawTop = Math.floor((box?.top ?? 0) - pad);
  const rawRight = Math.ceil((box?.left ?? 0) + (box?.width ?? 0) + pad);
  const rawBottom = Math.ceil((box?.top ?? 0) + (box?.height ?? 0) + pad);

  const left = Math.max(0, Math.min(imgWidth, Number.isFinite(rawLeft) ? rawLeft : 0));
  const top = Math.max(0, Math.min(imgHeight, Number.isFinite(rawTop) ? rawTop : 0));
  const right = Math.max(0, Math.min(imgWidth, Number.isFinite(rawRight) ? rawRight : 0));
  const bottom = Math.max(0, Math.min(imgHeight, Number.isFinite(rawBottom) ? rawBottom : 0));

  return {
    left,
    top,
    width: Math.max(0, right - left),
    height: Math.max(0, bottom - top),
  };
}

/**
 * Native libvips C++ backed physical irreversible pixel overwriting renderer.
 * Conforms to IMaskRenderer contract and TC-303, TC-304, TC-308 specifications.
 */
export class SharpMaskRenderer implements IMaskRenderer {
  private readonly options: Required<SharpRendererOptions>;

  constructor(options: SharpRendererOptions = {}) {
    const concurrency = options.concurrency ?? 2;
    const simd = options.simd ?? true;
    const cacheMB = options.cacheMemoryLimitMB ?? 50;

    sharp.concurrency(concurrency);
    sharp.simd(simd);
    sharp.cache({ memory: cacheMB, items: 100, files: 0 });

    this.options = {
      concurrency,
      simd,
      defaultStrategy: options.defaultStrategy ?? 'black_box',
      pixelateScale: options.pixelateScale ?? 10,
      blurSigma: options.blurSigma ?? 15,
      autoPurgeCache: options.autoPurgeCache ?? false,
      cacheMemoryLimitMB: cacheMB,
      keepMetadata: options.keepMetadata ?? false,
    };
  }

  /**
   * Release libvips native memory pool and purge file caches [RSK-12].
   */
  public purgeMemory(): void {
    sharp.cache(false);
    sharp.cache({ memory: this.options.cacheMemoryLimitMB, items: 100, files: 0 });
  }

  /**
   * Complete deconstruction and release of libvips memory pool [RSK-12].
   */
  public dispose(): void {
    sharp.cache(false);
  }

  /**
   * Inspect current libvips cache statistics.
   */
  public getMemoryUsage(): CacheResult {
    return sharp.cache();
  }

  /**
   * Check whether SIMD hardware acceleration is currently active.
   */
  public isSimdEnabled(): boolean {
    return sharp.simd();
  }

  /**
   * Physically overwrite sensitive pixel regions on the base image buffer,
   * validating coordinate sanity and reporting physical accounting (DEC-11, RSK-15, TC-311).
   *
   * @param imageBuffer Raw encoded image buffer (PNG, JPEG, WebP, TIFF)
   * @param masks Redaction masks to physically burn into image
   * @param outputFormat Target encoded format ('png' | 'jpeg' | 'webp')
   * @returns RenderResult containing redacted buffer, rendered count, invalid count, and warnings
   */
  public async renderResult(
    imageBuffer: Buffer,
    masks: RedactionMask[],
    outputFormat?: 'png' | 'jpeg' | 'webp'
  ): Promise<RenderResult> {
    if (!imageBuffer || imageBuffer.length === 0) {
      throw new MaskraError(
        'Cannot render empty or null image buffer',
        MaskraErrorCode.ERR_IMAGE_DECODE_FAILED,
        'RENDERING'
      );
    }

    let metadata: Metadata;
    try {
      metadata = await sharp(imageBuffer).metadata();
    } catch (err) {
      throw new MaskraError(
        `Failed to decode image buffer: ${err instanceof Error ? err.message : String(err)}`,
        MaskraErrorCode.ERR_IMAGE_DECODE_FAILED,
        'RENDERING',
        { originalError: String(err) }
      );
    }

    const imgWidth = metadata.width;
    const imgHeight = metadata.height;
    if (!imgWidth || !imgHeight || imgWidth <= 0 || imgHeight <= 0) {
      throw new MaskraError(
        'Decoded image has invalid zero dimensions',
        MaskraErrorCode.ERR_IMAGE_DECODE_FAILED,
        'RENDERING'
      );
    }

    // When zero masks are provided: strip metadata and re-encode to ensure zero information leak
    if (!masks || masks.length === 0) {
      let pipeline = sharp(imageBuffer);
      if (this.options.keepMetadata) {
        pipeline = pipeline.withMetadata();
      }
      pipeline = this.applyOutputFormat(pipeline, outputFormat, metadata.format);
      const outBuf = await pipeline.toBuffer();
      if (this.options.autoPurgeCache) {
        this.purgeMemory();
      }
      return {
        redactedBuffer: outBuf,
        renderedCount: 0,
        invalidCount: 0,
      };
    }

    const compositeList: OverlayOptions[] = [];
    const blackBoxSvgElements: string[] = [];
    let renderedCount = 0;
    let invalidCount = 0;
    const warnings: string[] = [];

    // Group and prepare masks
    for (const mask of masks) {
      const box = mask.targetBox;
      if (!isValidBox(box)) {
        invalidCount++;
        const rawBox = box as unknown as Record<string, unknown> | null | undefined;
        const reason =
          !rawBox || typeof rawBox !== 'object'
            ? 'MISSING_BOX'
            : typeof rawBox.left !== 'number' ||
                typeof rawBox.top !== 'number' ||
                typeof rawBox.width !== 'number' ||
                typeof rawBox.height !== 'number' ||
                !Number.isFinite(rawBox.left) ||
                !Number.isFinite(rawBox.top) ||
                !Number.isFinite(rawBox.width) ||
                !Number.isFinite(rawBox.height)
              ? 'INVALID_COORDINATES_NAN'
              : typeof rawBox.width === 'number' && typeof rawBox.height === 'number' && (rawBox.width <= 0 || rawBox.height <= 0)
                ? 'ZERO_OR_NEGATIVE_DIMENSION'
                : 'INVALID_BOX_GEOMETRY';
        warnings.push(
          `Entity ${mask.entityType || 'UNKNOWN'}: Skipped due to ${reason} (${JSON.stringify(box)})`
        );
        continue;
      }

      const strategy = mask.strategy ?? this.options.defaultStrategy;
      const clamped = clampBox(box, mask.padding ?? 0, imgWidth, imgHeight);
      if (clamped.width <= 0 || clamped.height <= 0) {
        invalidCount++;
        warnings.push(
          `Entity ${mask.entityType || 'UNKNOWN'}: Skipped due to OUT_OF_BOUNDS clamped area 0 (${JSON.stringify(box)} -> ${JSON.stringify(clamped)})`
        );
        continue;
      }

      if (strategy === 'black_box') {
        const poly = (mask as unknown as { polygon?: Polygon4 }).polygon;
        if (poly && poly.length === 4) {
          const pts = poly.map((p: Point2D) => `${Math.round(p.x)},${Math.round(p.y)}`).join(' ');
          blackBoxSvgElements.push(`<polygon points="${pts}" fill="#000000" />`);
        } else {
          blackBoxSvgElements.push(
            `<rect x="${clamped.left}" y="${clamped.top}" width="${clamped.width}" height="${clamped.height}" fill="#000000" />`
          );
        }
        renderedCount++;
      } else if (strategy === 'pixelate') {
        const divisor = Math.max(1, this.options.pixelateScale);
        const downW = Math.max(1, Math.round(clamped.width / divisor));
        const downH = Math.max(1, Math.round(clamped.height / divisor));

        const smallPatch = await sharp(imageBuffer)
          .extract({
            left: clamped.left,
            top: clamped.top,
            width: clamped.width,
            height: clamped.height,
          })
          .resize(downW, downH)
          .png()
          .toBuffer();

        const patch = await sharp(smallPatch)
          .resize(clamped.width, clamped.height, { kernel: 'nearest' })
          .png()
          .toBuffer();

        compositeList.push({
          input: patch,
          left: clamped.left,
          top: clamped.top,
          blend: 'over',
        });
        renderedCount++;
      } else if (strategy === 'blur') {
        const sigma = Math.max(15, this.options.blurSigma);

        const patch = await sharp(imageBuffer)
          .extract({
            left: clamped.left,
            top: clamped.top,
            width: clamped.width,
            height: clamped.height,
          })
          .blur(sigma)
          .png()
          .toBuffer();

        compositeList.push({
          input: patch,
          left: clamped.left,
          top: clamped.top,
          blend: 'over',
        });
        renderedCount++;
      }
    }

    // Consolidate all solid black boxes into a single SVG overlay
    if (blackBoxSvgElements.length > 0) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${imgWidth}" height="${imgHeight}">${blackBoxSvgElements.join('')}</svg>`;
      compositeList.push({
        input: Buffer.from(svg),
        left: 0,
        top: 0,
        blend: 'over',
      });
    }

    // Execute atomic composite pass
    let pipeline = sharp(imageBuffer);
    if (compositeList.length > 0) {
      pipeline = pipeline.composite(compositeList);
    }

    if (this.options.keepMetadata) {
      pipeline = pipeline.withMetadata();
    }

    pipeline = this.applyOutputFormat(pipeline, outputFormat, metadata.format);
    const finalBuffer = await pipeline.toBuffer();

    if (this.options.autoPurgeCache) {
      this.purgeMemory();
    }

    return {
      redactedBuffer: finalBuffer,
      renderedCount,
      invalidCount,
      warnings: warnings.length > 0 ? warnings : undefined,
    };
  }

  /**
   * Physically overwrite sensitive pixel regions on the base image buffer.
   * Backward-compatible delegation to renderResult (DEC-11).
   *
   * @param imageBuffer Raw encoded image buffer (PNG, JPEG, WebP, TIFF)
   * @param masks Redaction masks to physically burn into image
   * @param outputFormat Target encoded format ('png' | 'jpeg' | 'webp')
   * @returns Clean, scrubbed, irreversibly redacted image buffer
   */
  public async render(
    imageBuffer: Buffer,
    masks: RedactionMask[],
    outputFormat?: 'png' | 'jpeg' | 'webp'
  ): Promise<Buffer> {
    const result = await this.renderResult(imageBuffer, masks, outputFormat);
    return result.redactedBuffer;
  }

  /**
   * Apply appropriate encoding format to the Sharp pipeline.
   */
  private applyOutputFormat(
    pipeline: Sharp,
    outputFormat?: 'png' | 'jpeg' | 'webp',
    originalFormat?: string
  ): Sharp {
    const targetFormat =
      outputFormat ??
      (originalFormat === 'jpeg' || originalFormat === 'jpg'
        ? 'jpeg'
        : originalFormat === 'webp'
          ? 'webp'
          : 'png');

    switch (targetFormat) {
      case 'jpeg':
        return pipeline.jpeg({ quality: 90 });
      case 'webp':
        return pipeline.webp({ quality: 90 });
      case 'png':
      default:
        return pipeline.png({ compressionLevel: 6 });
    }
  }
}
