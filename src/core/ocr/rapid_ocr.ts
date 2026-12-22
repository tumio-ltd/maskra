/**
 * RapidOCR Native Pipeline Adapter for PP-OCRv4 (WP-104.4, TC-401)
 * Integrates DBNet detection, affine deskewing, SVTR/CRNN recognition, and CTC decoding
 * @module maskra/core/ocr/rapid_ocr
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IOcrEngine, OcrResult, OcrTextLine } from '../types/ocr.js';
import { decodeCtcGreedy, parseCharacterDictionary } from './ctc_decoder.js';
import { resolveOcrArtifacts } from './model_manager.js';
import { OrtSessionManager } from './ort_session.js';
import { TextRecognizerOperator } from './rec_infer.js';
import { TextDetector, type TextDetectorOptions } from './text_detector.js';
import { warpAndNormalizeTextLine } from './text_warper.js';

export interface RapidOcrOptions {
  modelPath?: string;
  threads?: number;
  detectorOptions?: TextDetectorOptions;
  dictionary?: string[];
}

/**
 * Standard minimal fallback dictionary covering digits, ASCII letters, and common policy tokens
 * used when external dictionary file is not yet downloaded or in unit tests.
 */
const DEFAULT_INLINE_KEYS = [
  '0',
  '1',
  '2',
  '3',
  '4',
  '5',
  '6',
  '7',
  '8',
  '9',
  'A',
  'B',
  'C',
  'D',
  'E',
  'F',
  'G',
  'H',
  'I',
  'J',
  'K',
  'L',
  'M',
  'N',
  'O',
  'P',
  'Q',
  'R',
  'S',
  'T',
  'U',
  'V',
  'W',
  'X',
  'Y',
  'Z',
  'a',
  'b',
  'c',
  'd',
  'e',
  'f',
  'g',
  'h',
  'i',
  'j',
  'k',
  'l',
  'm',
  'n',
  'o',
  'p',
  'q',
  'r',
  's',
  't',
  'u',
  'v',
  'w',
  'x',
  'y',
  'z',
  ':',
  '：',
  '-',
  '/',
  '(',
  ')',
  '（',
  '）',
  '.',
  ',',
  '，',
  '。',
  '投',
  '保',
  '人',
  '被',
  '险',
  '受',
  '益',
  '单',
  '证',
  '号',
  '件',
  '身',
  '份',
  '住',
  '址',
  '联',
  '系',
  '电',
  '话',
  '金',
  '额',
  '期',
  '限',
  '甲',
  '方',
  '乙',
  '中',
  '国',
  '平',
  '安',
  '人',
  '寿',
  '财',
  '产',
  '责',
  '任',
  '条',
  '款',
  '附',
  '加',
  '重',
  '大',
  '疾',
  '病',
  '医',
  '疗',
  '保',
  '障',
  '额',
  '度',
  '元',
  '年',
  '月',
  '日',
  '男',
  '女',
];

/**
 * RapidOCR Engine native Node-API implementation for PP-OCRv4.
 */
export class RapidOcrEngine implements IOcrEngine {
  private sessionManager: OrtSessionManager;
  private detector: TextDetector | null = null;
  private recognizer: TextRecognizerOperator | null = null;
  private dictionary: string[] = [];
  private isInitialized = false;

  constructor(private options: RapidOcrOptions = {}) {
    this.sessionManager = new OrtSessionManager({
      intraOpNumThreads: options.threads ?? 4,
    });
  }

  /**
   * Initializes ONNX sessions, warms up inference sessions, and loads character dictionary.
   */
  public async init(config?: { modelPath?: string; threads?: number }): Promise<void> {
    if (this.isInitialized) {
      return;
    }

    const modelDir = config?.modelPath ?? this.options.modelPath;
    const artifacts = resolveOcrArtifacts(modelDir);

    // 1. Load dictionary
    if (this.options.dictionary && this.options.dictionary.length > 0) {
      this.dictionary = this.options.dictionary;
    } else if (artifacts.dictPath && fs.existsSync(artifacts.dictPath)) {
      const content = fs.readFileSync(artifacts.dictPath, 'utf-8');
      this.dictionary = parseCharacterDictionary(content);
    } else {
      // Look for dictionary relative to source root
      try {
        const currentFile = fileURLToPath(import.meta.url);
        const pkgRoot = path.resolve(path.dirname(currentFile), '../../../');
        const defaultDict = path.join(pkgRoot, 'configs', 'ppocr_keys_v1.txt');
        if (fs.existsSync(defaultDict)) {
          this.dictionary = parseCharacterDictionary(fs.readFileSync(defaultDict, 'utf-8'));
        } else {
          this.dictionary = DEFAULT_INLINE_KEYS;
        }
      } catch {
        this.dictionary = DEFAULT_INLINE_KEYS;
      }
    }

    // 2. Load model sessions if available
    if (artifacts.detPath && fs.existsSync(artifacts.detPath)) {
      await this.sessionManager.loadSession('ocr_det', artifacts.detPath, { warmup: true });
    }

    if (artifacts.recPath && fs.existsSync(artifacts.recPath)) {
      await this.sessionManager.loadSession('ocr_rec', artifacts.recPath, { warmup: true });
    }

    this.detector = new TextDetector(this.sessionManager, 'ocr_det', this.options.detectorOptions);
    this.recognizer = new TextRecognizerOperator(this.sessionManager, 'ocr_rec');
    this.isInitialized = true;
  }

  /**
   * Performs end-to-end OCR text detection and recognition on an image buffer.
   */
  public async recognize(imageBuffer: Buffer): Promise<OcrResult> {
    if (!this.isInitialized) {
      await this.init();
    }

    const startTime = performance.now();

    if (!this.detector || !this.recognizer) {
      throw new Error('RapidOcrEngine is not initialized properly');
    }

    // 1. Text Line Detection (DBNet)
    const detectedBoxes = await this.detector.detect(imageBuffer);

    // 2. Text Line Recognition (SVTR/CRNN) & CTC Decoding
    const lines: OcrTextLine[] = [];

    for (const box of detectedBoxes) {
      try {
        // Warp perspective & normalize to 48px height
        const warped = await warpAndNormalizeTextLine(imageBuffer, box.polygon);

        // Run recognition inference
        const recOutput = await this.recognizer.infer(warped.tensor);

        // Decode CTC characters
        const decoded = decodeCtcGreedy(
          recOutput.data,
          recOutput.timeSteps,
          recOutput.classCount,
          this.dictionary,
          false
        );

        lines.push({
          polygon: box.polygon,
          bbox: box.bbox,
          text: decoded.text,
          confidence: decoded.confidence,
          rotationAngle: warped.rotationAngle,
        });
      } catch {
        // Fallback for empty or corrupt slice: record box with zero text
        lines.push({
          polygon: box.polygon,
          bbox: box.bbox,
          text: '',
          confidence: 0,
        });
      }
    }

    const durationMs = Math.round(performance.now() - startTime);

    return {
      lines,
      imageWidth: 0, // Filled by caller or metadata probe
      imageHeight: 0,
      durationMs,
    };
  }

  /**
   * Disposes underlying ONNX sessions and frees native C++ heap memory.
   */
  public async dispose(): Promise<void> {
    await this.sessionManager.dispose();
    this.isInitialized = false;
    this.detector = null;
    this.recognizer = null;
  }

  public get initialized(): boolean {
    return this.isInitialized;
  }

  public get internalSessionManager(): OrtSessionManager {
    return this.sessionManager;
  }
}
