/**
 * Maskra Unified Pipeline Facade and Lifecycle Orchestrator (WP-113 / TC-401)
 * Coordinates OCR recognition, 4-stage cascade PII detection, physical coordinate interpolation,
 * atomic irreversible rendering, and SHA256 cryptographic audit generation.
 * @module maskra/core/pipeline/maskra-pipeline
 */

import * as crypto from 'node:crypto';
import type {
  IMaskraPipeline,
  PipelineOptions,
  PipelineOutput,
  BatchItemInput,
  BatchItemOutput,
} from '../types/pipeline.js';
import type { IOcrEngine, OcrResult } from '../types/ocr.js';
import type {
  IMaskRenderer,
  RedactionMask,
  DetectedEntity,
  CascadeDetectorStage,
  RenderResult,
} from '../types/pii.js';
import { PiiEntityType } from '../types/pii.js';
import type { BoundingBox } from '../types/geometry.js';
import type { AuditRecord } from '../types/audit.js';
import { MaskraError, MaskraErrorCode } from '../types/error.js';
import { RapidOcrEngine } from '../ocr/rapid_ocr.js';
import { SharpMaskRenderer } from '../renderer/sharp_renderer.js';
import { RegexPiiEngine } from '../pii/regex/engine.js';
import { AnchorTrieDetector } from '../pii/anchors/anchor-trie-arbiter.js';
import { PERSON_STOP_WORDS } from '../pii/anchors/anchor-detector.js';
import { WhitelistBus, getSharedWhitelistBus } from '../pii/whitelist/whitelist-bus.js';
import { disambiguateCorporateEntities } from '../pii/srl/semantic-role-labeler.js';
import { CjkInterpolator } from '../interpolation/cjk-interpolator.js';
import { BertNerDetector } from '../pii/ner/bert-ner.js';
import {
  BackpressureBatchScheduler,
  type BatchSchedulerOptions,
} from '../batch/batch-worker.js';
import { resolveProfile } from '../profile/index.js';

export interface MaskraPipelineDependencies {
  ocrEngine?: IOcrEngine;
  renderer?: IMaskRenderer;
  cjkInterpolator?: CjkInterpolator;
  whitelistBus?: WhitelistBus;
  regexEngine?: RegexPiiEngine;
  anchorTrieDetector?: AnchorTrieDetector;
  nerDetector?: BertNerDetector;
}

/** Internal lifecycle state machine */
export type PipelineState = 'UNINITIALIZED' | 'INITIALIZING' | 'READY' | 'DISPOSED';

/**
 * Top-Level Maskra Unified Pipeline Facade
 */
export class MaskraPipeline implements IMaskraPipeline {
  private readonly ocrEngine: IOcrEngine;
  private readonly renderer: IMaskRenderer;
  private readonly cjkInterpolator: CjkInterpolator;
  private readonly whitelistBus: WhitelistBus;
  private readonly regexEngine: RegexPiiEngine;
  private readonly anchorTrieDetector: AnchorTrieDetector;
  private readonly nerDetector: BertNerDetector;

  private state: PipelineState = 'UNINITIALIZED';
  private initPromise: Promise<void> | null = null;

  public constructor(deps?: MaskraPipelineDependencies) {
    this.ocrEngine = deps?.ocrEngine ?? new RapidOcrEngine();
    this.renderer = deps?.renderer ?? new SharpMaskRenderer();
    this.cjkInterpolator = deps?.cjkInterpolator ?? new CjkInterpolator();
    this.whitelistBus = deps?.whitelistBus ?? getSharedWhitelistBus();
    this.regexEngine = deps?.regexEngine ?? new RegexPiiEngine();
    this.anchorTrieDetector = deps?.anchorTrieDetector ?? new AnchorTrieDetector();
    this.nerDetector = deps?.nerDetector ?? new BertNerDetector();
  }

  /** Current lifecycle status */
  public get currentState(): PipelineState {
    return this.state;
  }

  /**
   * Asynchronously initializes OCR models and warms up inference sessions.
   * Concurrency-safe Promise lock prevents duplicate initialization under concurrent requests.
   */
  public async init(): Promise<void> {
    if (this.state === 'READY') {
      return;
    }
    if (this.state === 'DISPOSED') {
      throw new MaskraError(
        'Pipeline has been disposed and cannot be re-initialized',
        MaskraErrorCode.ERR_MODEL_INIT_FAILED,
        'INIT'
      );
    }
    if (this.initPromise) {
      return this.initPromise;
    }

    this.initPromise = (async () => {
      this.state = 'INITIALIZING';
      try {
        await this.ocrEngine.init();
        await this.nerDetector.init();
        this.state = 'READY';
      } catch (err) {
        this.state = 'UNINITIALIZED';
        this.initPromise = null;
        throw new MaskraError(
          `Pipeline initialization failed: ${err instanceof Error ? err.message : String(err)}`,
          MaskraErrorCode.ERR_MODEL_INIT_FAILED,
          'INIT',
          { originalError: String(err) }
        );
      }
    })();

    return this.initPromise;
  }

  /**
   * Executes end-to-end redaction on a single image buffer.
   */
  public async redact(
    imageBuffer: Buffer,
    options?: PipelineOptions
  ): Promise<PipelineOutput> {
    if (this.state === 'DISPOSED') {
      throw new MaskraError(
        'Cannot redact image on disposed pipeline',
        MaskraErrorCode.ERR_MODEL_INIT_FAILED,
        'INIT'
      );
    }
    if (!imageBuffer || imageBuffer.length === 0) {
      throw new MaskraError(
        'Input imageBuffer is empty or null',
        MaskraErrorCode.ERR_IMAGE_DECODE_FAILED,
        'DECODE'
      );
    }

    // Auto lazy-initialize with Promise lock if not ready
    if (this.state !== 'READY') {
      await this.init();
    }

    const tStart = performance.now();
    const jobId = `job_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;

    // Resolve Document Profile if configured (07 Specification / WP-108)
    const profile = resolveProfile(options?.profile);

    // Optional user custom whitelist terms + Profile domain whitelists
    let activeWhitelist = this.whitelistBus;
    if (
      (options?.whitelist && options.whitelist.length > 0) ||
      (profile?.domainWhitelist && profile.domainWhitelist.length > 0)
    ) {
      activeWhitelist = new WhitelistBus();
      if (profile?.domainWhitelist) {
        for (const wPath of profile.domainWhitelist) {
          await activeWhitelist.loadDomainWhitelist(wPath);
        }
      }
      if (options?.whitelist) {
        await activeWhitelist.loadUserWhitelist(options.whitelist);
      }
    }

    // Determine target entity filter
    let targetEntities = options?.entities;
    if (!targetEntities && profile?.activeEntities) {
      targetEntities = profile.activeEntities;
    }
    if (options?.maskVehicleId === false && targetEntities) {
      targetEntities = targetEntities.filter((t) => t !== PiiEntityType.CUSTOM);
    } else if (
      (options?.maskVehicleId === true || profile?.profileId === 'insurance_policy') &&
      targetEntities
    ) {
      if (!targetEntities.includes(PiiEntityType.CUSTOM)) {
        targetEntities = [...targetEntities, PiiEntityType.CUSTOM];
      }
    }

    // Stage 1: OCR Recognition
    const tOcrStart = performance.now();
    let ocrResult: OcrResult;
    try {
      ocrResult = await this.ocrEngine.recognize(imageBuffer);
    } catch (err) {
      throw new MaskraError(
        `OCR recognition failed: ${err instanceof Error ? err.message : String(err)}`,
        MaskraErrorCode.ERR_MODEL_INIT_FAILED,
        'OCR',
        { originalError: String(err) }
      );
    }
    const ocrMs = performance.now() - tOcrStart;

    // Stage 2: 4-Tier Cascade Detection across OCR text lines
    const tDetStart = performance.now();
    const candidateEntitiesByLine: Array<{
      lineIdx: number;
      entities: DetectedEntity[];
    }> = [];

    const auditEntitySummaries: Array<{
      type: PiiEntityType;
      textSha256: string;
      textLength: number;
      box: BoundingBox;
      confidence: number;
      sourceStage: CascadeDetectorStage;
    }> = [];

    const entityCounts: Partial<Record<PiiEntityType, number>> = {};

    for (let lIdx = 0; lIdx < ocrResult.lines.length; lIdx++) {
      const line = ocrResult.lines[lIdx]!;
      const lineText = line.text;
      if (!lineText || lineText.trim().length === 0) {
        continue;
      }

      const lineEntities: DetectedEntity[] = [];

      // 2.1 Regex PII Detection
      const regexEntities = this.regexEngine.detectText(lineText);
      for (const ent of regexEntities) {
        if (!targetEntities || targetEntities.includes(ent.type)) {
          lineEntities.push(ent);
        }
      }

      // 2.2 Anchor & Trie Gazetteer Detection
      const anchorTrieEntities = this.anchorTrieDetector.detectSync(lineText);
      for (const ent of anchorTrieEntities) {
        if (!targetEntities || targetEntities.includes(ent.type)) {
          // Avoid duplicate range overlap with regex
          const overlaps = lineEntities.some(
            (e) => Math.max(e.startIdx, ent.startIdx) < Math.min(e.endIdx, ent.endIdx)
          );
          if (!overlaps) {
            lineEntities.push(ent);
          }
        }
      }

      // 2.3 Stage 3: ONNX BERT-NER / Narrative Semantic Detection
      const nerEntities = await this.nerDetector.detectText(lineText);
      for (const ent of nerEntities) {
        if (!targetEntities || targetEntities.includes(ent.type)) {
          const overlaps = lineEntities.some(
            (e) => Math.max(e.startIdx, ent.startIdx) < Math.min(e.endIdx, ent.endIdx)
          );
          if (!overlaps) {
            lineEntities.push(ent);
          }
        }
      }

      // 2.4 Corporate SRL & Disambiguation
      const shouldRunSRL = profile ? profile.enableCorporateSRL !== false : true;
      if (shouldRunSRL) {
        const srlResults = disambiguateCorporateEntities(lineText, activeWhitelist);
        for (const srl of srlResults) {
          if (!srl.isExempt) {
            if (!targetEntities || targetEntities.includes(srl.entity.type)) {
              const overlapIndex = lineEntities.findIndex(
                (e) =>
                  Math.max(e.startIdx, srl.entity.startIdx) <
                  Math.min(e.endIdx, srl.entity.endIdx)
              );
              if (overlapIndex === -1) {
                lineEntities.push(srl.entity);
              } else {
                const existing = lineEntities[overlapIndex]!;
                const srlLen = srl.entity.endIdx - srl.entity.startIdx;
                const existingLen = existing.endIdx - existing.startIdx;
                if (
                  srlLen > existingLen ||
                  (srlLen === existingLen && existing.type === PiiEntityType.ADDRESS)
                ) {
                  lineEntities[overlapIndex] = srl.entity;
                }
              }
            }
          } else {
            // If SRL determined the entity is EXEMPT, eliminate any overlapping candidates from lineEntities
            for (let i = lineEntities.length - 1; i >= 0; i--) {
              const e = lineEntities[i]!;
              if (
                Math.max(e.startIdx, srl.entity.startIdx) <
                Math.min(e.endIdx, srl.entity.endIdx)
              ) {
                lineEntities.splice(i, 1);
              }
            }
          }
        }

        // Multi-line Corporate Address Exemption:
        // If an address is preceded by a corporate address label or issuer organization name
        if (lIdx > 0 && lineEntities.some((e) => e.type === PiiEntityType.ADDRESS)) {
          const prevLineText = (ocrResult.lines[lIdx - 1]?.text || '').trim();
          const prevPrevLineText =
            lIdx > 1 ? (ocrResult.lines[lIdx - 2]?.text || '').trim() : '';
          const isPrecededByCorporateAddressLabel =
            /(?:营业场所|经营场所|办公|注册|分支机构|机构|公司|承保机构|服务机构|代理机构|经办机构|险公司)地址[:：]?$/.test(
              prevLineText
            ) ||
            /(?:营业场所|经营场所|办公|注册|分支机构|机构|公司|承保机构|服务机构|代理机构|经办机构|险公司)地址[:：]?$/.test(
              prevPrevLineText
            );
          const isPrecededByCarrierName =
            /(?:股份有限公司|有限责任公司|支公司|分公司|保险公司)$/.test(
              prevLineText
            );
          if (isPrecededByCorporateAddressLabel || isPrecededByCarrierName) {
            for (let i = lineEntities.length - 1; i >= 0; i--) {
              if (lineEntities[i]!.type === PiiEntityType.ADDRESS) {
                lineEntities.splice(i, 1);
              }
            }
          }
        }
      }

      // 2.4 Whitelist Bus Filtering
      const survivingEntities = activeWhitelist.filterEntities(lineEntities);

      if (survivingEntities.length > 0) {
        candidateEntitiesByLine.push({
          lineIdx: lIdx,
          entities: survivingEntities,
        });
      }
    }

    // 2.5 2D Spatial Table Key-Value Alignment Pairing (RSK-13, TC-401)
    // Resolves disjoint multi-column tables where label anchor and value reside in distinct bounding boxes
    const POLICY_NUM_KEY_REGEX =
      /^(?:保单号(?:码)?|保险单号(?:码)?|投保单号(?:码)?|批单号(?:码)?|申请单号(?:码)?|保单编号|合同编号|确认书号|Policy\s*(?:No\.?|Number))[\s:：]*$/i;
    const PERSON_NAME_KEY_REGEX =
      /^(?:投保人(?:姓名)?|被保险人(?:姓名)?|被保人(?:姓名)?|主被保险人|连带被保险人|受益人(?:姓名)?|联系人(?:姓名)?|经办人(?:姓名)?|客户姓名|签约人|法定代表人|负责人|姓名)[\s:：]*$/;

    for (let kIdx = 0; kIdx < ocrResult.lines.length; kIdx++) {
      const kLine = ocrResult.lines[kIdx]!;
      const kText = kLine.text.trim();
      let targetType: PiiEntityType | null = null;
      let valueValidator: ((val: string) => boolean) | null = null;

      if (POLICY_NUM_KEY_REGEX.test(kText)) {
        targetType = PiiEntityType.CUSTOM;
        valueValidator = (v: string) => /^[A-Za-z0-9\-_]{8,30}$/.test(v);
      } else if (PERSON_NAME_KEY_REGEX.test(kText)) {
        targetType = PiiEntityType.PERSON;
        valueValidator = (v: string) => /^[\u4e00-\u9fa5]{1,4}$/.test(v) && !PERSON_STOP_WORDS.has(v);
      }

      if (targetType && valueValidator) {
        if (targetEntities && !targetEntities.includes(targetType)) {
          continue;
        }

        const kCenterY = kLine.bbox.top + kLine.bbox.height / 2;
        let bestVIdx = -1;
        let minLeftDiff = Infinity;

        for (let vIdx = 0; vIdx < ocrResult.lines.length; vIdx++) {
          if (kIdx === vIdx) continue;
          const vLine = ocrResult.lines[vIdx]!;
          const vCenterY = vLine.bbox.top + vLine.bbox.height / 2;
          const maxH = Math.max(kLine.bbox.height, vLine.bbox.height);

          // Horizontal row alignment: centers must be within 80% of line height
          if (Math.abs(kCenterY - vCenterY) <= maxH * 0.8 && vLine.bbox.left > kLine.bbox.left) {
            const leftDiff = vLine.bbox.left - kLine.bbox.left;
            if (leftDiff < minLeftDiff) {
              const vText = vLine.text.trim();
              if (valueValidator(vText)) {
                minLeftDiff = leftDiff;
                bestVIdx = vIdx;
              }
            }
          }
        }

        if (bestVIdx >= 0) {
          const vLine = ocrResult.lines[bestVIdx]!;
          const vText = vLine.text.trim();
          const existingCandidate = candidateEntitiesByLine.find((c) => c.lineIdx === bestVIdx);
          const alreadyCovered = existingCandidate?.entities.some(
            (e) => e.type === targetType || (e.startIdx === 0 && e.endIdx >= vText.length)
          );

          if (!alreadyCovered) {
            const startIdx = vLine.text.indexOf(vText);
            const endIdx = startIdx + vText.length;
            const newEntity: DetectedEntity = {
              type: targetType,
              text: vText,
              startIdx: startIdx >= 0 ? startIdx : 0,
              endIdx: startIdx >= 0 ? endIdx : vText.length,
              confidence: 0.98,
              sourceStage: 'STAGE_1_ANCHOR',
            };

            const surviving = activeWhitelist.filterEntities([newEntity]);
            if (surviving.length > 0) {
              if (existingCandidate) {
                existingCandidate.entities.push(...surviving);
              } else {
                candidateEntitiesByLine.push({
                  lineIdx: bestVIdx,
                  entities: surviving,
                });
              }
            }
          }
        }
      }
    }
    const detectionMs = performance.now() - tDetStart;

    // Stage 3: Coordinate Physical Interpolation & Zero-Plaintext Fingerprinting
    const tInterpStart = performance.now();
    const redactionMasks: RedactionMask[] = [];

    for (const item of candidateEntitiesByLine) {
      const line = ocrResult.lines[item.lineIdx]!;
      const rawSpans = item.entities.map((e) => ({
        start: e.startIdx,
        end: e.endIdx,
        type: e.type,
      }));

      // Interpolate sub-polygons and bounding boxes
      const interpolatedMasks = this.cjkInterpolator.interpolateLineEntities(
        line.polygon,
        line.text,
        rawSpans,
        {
          paddingRatio: options?.paddingRatio ?? profile?.paddingRatio ?? 0.04,
          imageBounds:
            ocrResult.imageWidth > 0 && ocrResult.imageHeight > 0
              ? { width: ocrResult.imageWidth, height: ocrResult.imageHeight }
              : undefined,
        }
      );

      // RSK-05: Instant plaintext hashing & zero-plaintext memory deconstruction
      for (let i = 0; i < item.entities.length; i++) {
        const ent = item.entities[i]!;
        const textToHash = ent.text ?? '';
        const sha256 = crypto.createHash('sha256').update(textToHash).digest('hex');

        // Update statistics
        entityCounts[ent.type] = (entityCounts[ent.type] ?? 0) + 1;

        const matchingMask = interpolatedMasks[i] ?? interpolatedMasks[0];
        const box = matchingMask ? matchingMask.boundingBox : line.bbox;

        auditEntitySummaries.push({
          type: ent.type,
          textSha256: sha256,
          textLength: textToHash.length,
          box,
          confidence: ent.confidence,
          sourceStage: ent.sourceStage,
        });

        // Instant deconstruction: scrub plaintext reference immediately
        ent.text = '';
      }

      for (const mask of interpolatedMasks) {
        redactionMasks.push({
          targetBox: mask.boundingBox,
          entityType: (mask.types[0] as PiiEntityType) ?? PiiEntityType.PERSON,
          strategy: options?.strategy ?? 'black_box',
          padding: 0,
        });
      }
    }
    const interpolationMs = performance.now() - tInterpStart;

    // Stage 4: Physical Native Irreversible Rendering (DEC-11, RSK-15)
    const tRenderStart = performance.now();
    let renderResult: RenderResult;
    try {
      if (typeof this.renderer.renderResult === 'function') {
        renderResult = await this.renderer.renderResult(
          imageBuffer,
          redactionMasks,
          options?.lang === 'en' ? 'png' : undefined
        );
      } else {
        const buf = await this.renderer.render(
          imageBuffer,
          redactionMasks,
          options?.lang === 'en' ? 'png' : undefined
        );
        renderResult = {
          redactedBuffer: buf,
          renderedCount: redactionMasks.length,
          invalidCount: 0,
        };
      }
    } catch (err) {
      if (err instanceof MaskraError) {
        throw err;
      }
      throw new MaskraError(
        `Rendering failed: ${err instanceof Error ? err.message : String(err)}`,
        MaskraErrorCode.ERR_IMAGE_DECODE_FAILED,
        'RENDERING',
        { originalError: String(err) }
      );
    }
    const renderingMs = performance.now() - tRenderStart;

    // DEC-11: Strict security gate check
    if (options?.strict && renderResult.invalidCount > 0) {
      throw new MaskraError(
        `Strict safety gate violation: ${renderResult.invalidCount} sensitive region(s) skipped due to invalid bounding boxes`,
        MaskraErrorCode.ERR_INCOMPLETE_REDACTION,
        'RENDERING',
        {
          invalidCount: renderResult.invalidCount,
          renderedCount: renderResult.renderedCount,
          warnings: renderResult.warnings,
        }
      );
    }

    const totalMs = performance.now() - tStart;

    // Stage 5: Cryptographic Compliance Audit Record
    let auditRecord: AuditRecord | undefined;
    if (options?.generateAuditReport !== false) {
      const sourceSha256 = crypto.createHash('sha256').update(imageBuffer).digest('hex');
      auditRecord = {
        jobId,
        generatedAt: new Date().toISOString(),
        engineVersion: '0.1.0',
        sourceImage: {
          fileName: 'input_document',
          sha256: sourceSha256,
          width: ocrResult.imageWidth,
          height: ocrResult.imageHeight,
        },
        stats: {
          totalEntitiesFound: auditEntitySummaries.length,
          totalMasksApplied: renderResult.renderedCount,
          invalidMasksCount:
            renderResult.invalidCount > 0 ? renderResult.invalidCount : undefined,
          entityCounts,
        },
        warnings:
          renderResult.warnings && renderResult.warnings.length > 0
            ? renderResult.warnings
            : undefined,
        entities: auditEntitySummaries,
        timings: {
          ocrMs: Math.round(ocrMs * 10) / 10,
          detectionMs: Math.round(detectionMs * 10) / 10,
          interpolationMs: Math.round(interpolationMs * 10) / 10,
          renderingMs: Math.round(renderingMs * 10) / 10,
          totalMs: Math.round(totalMs * 10) / 10,
        },
      };
    }

    return {
      redactedImageBuffer: renderResult.redactedBuffer,
      auditRecord,
      masksAppliedCount: renderResult.renderedCount,
      masksDetectedCount: redactionMasks.length,
      invalidMasksCount: renderResult.invalidCount,
      warnings: renderResult.warnings,
    };
  }

  /**
   * Batch processing interface supporting AsyncIterable stream with 512MB backpressure and metadata probe (WP-115)
   */
  public async *redactBatch(
    items: AsyncIterable<BatchItemInput> | Array<BatchItemInput>,
    options?: PipelineOptions & BatchSchedulerOptions
  ): AsyncIterable<BatchItemOutput> {
    const scheduler = new BackpressureBatchScheduler({
      concurrency: options?.concurrency,
      maxMemoryRssMb: options?.maxMemoryRssMb,
      lowMemoryRssMb: options?.lowMemoryRssMb,
      largeImagePixelThreshold: options?.largeImagePixelThreshold,
      signal: options?.signal,
      getMemoryUsageRss: options?.getMemoryUsageRss,
    });
    yield* scheduler.processStream(this, items, options?.signal, options);
  }

  /**
   * Disposes OCR session resources and cleans up memory pool
   */
  public async dispose(): Promise<void> {
    this.state = 'DISPOSED';
    this.initPromise = null;

    if (this.ocrEngine.dispose) {
      await this.ocrEngine.dispose();
    }
    if (this.nerDetector.dispose) {
      await this.nerDetector.dispose();
    }
    if ((this.renderer as { dispose?: () => void }).dispose) {
      (this.renderer as { dispose?: () => void }).dispose?.();
    }
  }
}

/** Global singleton instance */
let sharedPipeline: MaskraPipeline | null = null;

/**
 * Returns shared pipeline singleton with concurrency-safe initialization
 */
export function getSharedMaskraPipeline(deps?: MaskraPipelineDependencies): IMaskraPipeline {
  if (!sharedPipeline || sharedPipeline.currentState === 'DISPOSED') {
    sharedPipeline = new MaskraPipeline(deps);
  }
  return sharedPipeline;
}

export { scrubError } from '../security/scrubber.js';
