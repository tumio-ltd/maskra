/**
 * ONNX BERT-NER Semantic Entity Detector with Graceful Fallback (WP-107, RSK-08, TC-207, TC-208)
 * Quantized INT8 BERT model wrapper for unstructured narrative text inference.
 * Automatically falls back to high-recall rule + Trie gazetteer state machine on offline/memory constraint.
 * @module maskra/core/pii/ner/bert-ner
 */

import type { InferenceSession } from 'onnxruntime-node';
import { resolveModelFile } from '../../ocr/model_manager.js';
import { createDummyTensor, OrtSessionManager } from '../../ocr/ort_session.js';
import {
  type DetectedEntity,
  type IPiiDetector,
  PiiEntityType,
} from '../../types/pii.js';
import type { OcrTextLine } from '../../types/ocr.js';
import { getSurnameTrie, hasValidSurnamePrefix } from '../gazetteers/trie-service.js';
import { WhitelistBus } from '../whitelist/whitelist-bus.js';

export const DEFAULT_NER_MODEL_NAME = 'bert_ner_int8.onnx';

/** BIO Label definitions for token classification */
export const NER_LABELS = [
  'O',
  'B-PER',
  'I-PER',
  'B-ORG',
  'I-ORG',
  'B-LOC',
  'I-LOC',
] as const;

export type NerLabel = (typeof NER_LABELS)[number];

export interface BertNerOptions {
  modelPath?: string;
  modelDir?: string;
  sessionManager?: OrtSessionManager;
  fallbackToRuleEngine?: boolean;
  confidenceThreshold?: number;
  maxSequenceLength?: number;
  threads?: number;
}

export interface TokenSpan {
  token: string;
  tokenId: number;
  startIdx: number;
  endIdx: number;
}

/** Common narrative context triggers for actors/persons in claim descriptions */
const NARRATIVE_PERSON_TRIGGERS = [
  '伤者',
  '患者',
  '受害者',
  '受害人',
  '死者',
  '同事',
  '同行人',
  '朋友',
  '司机',
  '车主',
  '驾驶员',
  '骑手',
  '投保人',
  '被保人',
  '当事人',
  '目击者',
  '亲属',
  '家属',
  '陪同人',
  '委托人',
  '经办人',
  '领款人',
  '业务员',
  '代理人',
  '被保险人',
  '承保人',
  '受益人',
  '雇员',
  '员工',
  '客户',
  '本人',
];

/** Preposition and verb particles connecting actors and actions */
const NARRATIVE_CONNECTORS = [
  '由',
  '经',
  '送至',
  '送往',
  '送入',
  '转入',
  '与',
  '和',
  '同',
  '跟',
  '并由',
  '被',
  '向',
  '到',
];

/** Common organization suffix keywords */
const ORG_SUFFIXES = [
  '综合门诊部',
  '社区卫生服务中心',
  '卫生服务站',
  '妇幼保健院',
  '急救中心',
  '卫生院',
  '门诊部',
  '卫生所',
  '医院',
  '诊所',
  '有限责任公司',
  '股份有限公司',
  '网络科技公司',
  '信息技术公司',
  '咨询有限公司',
  '经贸有限公司',
  '商贸有限公司',
  '物业管理公司',
  '保险代理公司',
  '财产保险公司',
  '人寿保险公司',
  '分公司',
  '支公司',
  '总公司',
  '集团',
  '公司',
  '会计师事务所',
  '律师事务所',
  '评估事务所',
  '公证处',
  '事务所',
  '农业专业合作社',
  '专业合作社',
  '合作社',
  '农村商业银行',
  '商业银行',
  '发展银行',
  '人民银行',
  '建设银行',
  '工商银行',
  '农业银行',
  '中国银行',
  '交通银行',
  '招商银行',
  '邮储银行',
  '支行',
  '分行',
  '银行',
  '信用社',
  '公安分局',
  '派出所',
  '交警大队',
  '交警支队',
  '交通支队',
  '公安局',
  '检察院',
  '法院',
  '司法局',
  '税务局',
  '市场监督管理局',
  '应急管理局',
  '民政局',
  '卫生局',
  '局',
  '大学',
  '学院',
  '高级中学',
  '初级中学',
  '中学',
  '小学',
  '实验学校',
  '学校',
  '幼儿园',
];

/** Stop words / non-person words that may coincidentally match a surname */
const PERSON_STOP_WORDS = new Set([
  '中国',
  '中华',
  '北京',
  '上海',
  '天津',
  '重庆',
  '广州',
  '深圳',
  '全国',
  '全省',
  '全市',
  '现场',
  '现场人员',
  '医生',
  '护士',
  '交警',
  '民警',
  '法官',
  '律师',
  '保险',
  '理赔',
  '出险',
  '报案',
  '事故',
  '车辆',
  '行人',
  '伤势',
  '病情',
  '时间',
  '地点',
  '医院',
  '公司',
  '情况',
  '处理',
  '进行',
  '发生',
  '到达',
  '送达',
  '随后',
  '当时',
  '立即',
  '自行',
  '目前',
  '导致',
  '造成',
  '申请',
  '申请材',
  '申请材料',
  '材料',
  '事实',
  '事实无误',
  '事实经过',
  '经过',
  '证明',
  '诊断',
  '救治',
  '抢救',
  '驾驶',
  '稳定',
  '轻微',
  '严重',
  '证言',
  // Domain Terms: Medical & Health Conditions
  '高血压',
  '心脏病',
  '冠心病',
  '心肌梗死',
  '脑梗死',
  '恶性肿瘤',
  '肝肾功能',
  '住院治疗',
  '外科手术',
  '物理治疗',
  '处方药物',
  '重度子痫',
  '早产',
  '早产儿',
  '发育迟缓',
  '吸烟史',
  '特药',
  '癌症',
  '糖尿病',
  '急诊',
  '体检',
  // Domain Terms: Insurance, Legal Clauses & Questionnaires
  '保险法',
  '保险合同',
  '保险标的',
  '如实告知',
  '告知义务',
  '解除合同',
  '合同解除',
  '保险事故',
  '赔偿责任',
  '退还保费',
  '投保告知',
  '健康状况',
  '声明表',
  '确认栏',
  '当事人',
  '受托人',
  '仲裁',
  '特别约定',
  '首年保费',
  '大写',
  '小写',
  '总额',
  '按年缴费',
  '责任免除',
  '免赔额',
  '给付比例',
  '意外身故',
  '意外伤害',
  '住院日额',
  '特定高额',
  '航空旅客',
  '双倍给付',
  '自费药械',
  '营业场所',
  '分支机构',
  '机构热线',
  '流水号',
  '校验码',
  '方案级别',
  '尊享版',
  '保障方案',
  '利益演示',
  '伤残评定',
  '合理医疗',
  '国家医保',
  '民航客机',
  '终身',
  '定期',
  '终身寿险',
  '重疾险',
  '保险期间',
  '等待期',
  '观察期',
  '缴费期',
  '期缴',
  '保费',
  '保额',
  '生效日',
  '合同生效日',
  '成立日',
  '合同成立日',
  '终止日',
  '合同终止日',
  '起保日',
  '满期日',
  '到期日',
  '签单日',
  '交费日',
  '法定继承人',
  '免责',
  // Domain Terms: Vehicle, Road, Traffic & Insurance Terms
  '司机',
  '驾驶员',
  '乘客',
  '乘员',
  '车主',
  '行人',
  '高架',
  '高速',
  '国道',
  '省道',
  '隧道',
  '立交桥',
  '道路',
  '机动车',
  '非机动车',
  '轿车',
  '货车',
  '客车',
  '挂车',
  '新车',
  '旧车',
  '整备',
  '排量',
  '功率',
  '核定',
  '载客',
  '燃油',
  '纯电动',
  '插电',
  '混动',
  '厂牌',
  '型号',
  '发动机',
  '车架',
  '号牌',
  '车牌',
  '里程',
  // Domain Terms: Insurance Clauses & Contract Words
  '终止',
  '连带',
  '关系',
  '盖章',
  '连续',
  '安排',
  '国境内',
  '境内',
  '境外',
  '金达',
  '温馨',
  '温馨提示',
  '方案名',
  '公司名',
  '方案',
  '类别',
  '类型',
  '经办',
  '经办人',
  '核保',
  '核保人',
  '签章',
  '打印',
  '出单',
  '保单',
  '条款',
  '免赔',
  '主险',
  '附加险',
  '不计免赔',
  '车上人员',
  '第三者',
  '自燃',
  '玻璃',
  '划痕',
  '涉水',
  '盗抢',
  '车损',
  '救援',
  '道路救援',
  '紧急救援',
  '代位求偿',
  '销售',
  '限在',
  '管辖',
  '争议',
  '诉讼',
  '通知',
  '我公司',
  '本保单',
  '投保单',
  '签发',
  '生效',
  '满期',
  '未决',
  '批改',
  '批单',
  '变更',
  '初次',
  '登记',
  '使用性质',
  '承保',
  '投保',
  '被保',
  '受益',
  '签名',
  '盖章处',
  '手印',
  '盖章生效',
  '法定节假日',
  '节假日',
  '工作日',
  '自然日',
  '整期',
  '分期',
  '按期',
  '逐笔',
  '清单',
  '明细',
  '备注',
  '附注',
  '通知我公司',
  // Document Structure & Headings
  '公司',
  '单位',
  '机构',
  '部门',
  '项目',
  '产品',
  '服务',
  '平台',
  '系统',
  '中心',
  '标志',
  '标的',
  '代码',
  '编码',
  '编号',
  '税率',
  '税额',
  '合计',
  '总计',
  '小计',
  '金额',
  '费用',
  '原件',
  '复印件',
  '扫描件',
  '电话',
  '网址',
  '传真',
  '邮编',
  '联系人',
  '联系电话',
]);

/** Punctuation, particles, verbs, and preposition characters that terminate a Chinese name */
const NAME_BOUNDARY_CHARS = new Set([
  '由',
  '经',
  '送',
  '至',
  '往',
  '入',
  '到',
  '在',
  '与',
  '和',
  '同',
  '跟',
  '被',
  '向',
  '已',
  '将',
  '并',
  '为',
  '是',
  '的',
  '了',
  '于',
  '着',
  '过',
  '对',
  '等',
  '其',
  '该',
  '从',
  '此',
  '即',
  '自',
  '称',
  '说',
  '办',
  '签',
  '报',
  '见',
  '问',
  '去',
  '来',
  '病',
  '伤',
  '正',
  '确',
  '陪',
  '患',
  '死',
  '亡',
  '住',
  '出',
  '入',
  '驾',
  '开',
  '倒',
  '撞',
  '翻',
  '摔',
  '砸',
  '碰',
  '冲',
  '诊',
  '医',
  '疗',
  '治',
  '抢',
  '救',
  '致',
  '申',
  '请',
  '提',
  '交',
  '认',
  '定',
  '，',
  '。',
  '、',
  '；',
  '：',
  '！',
  '？',
  ' ',
  '\t',
  '\n',
  '\r',
]);

/** Set of compound surnames */
const COMPOUND_SURNAMES_SET = new Set([
  '欧阳',
  '诸葛',
  '上官',
  '司马',
  '东方',
  '皇甫',
  '澹台',
  '公孙',
  '司徒',
  '司空',
  '宇文',
  '长孙',
  '慕容',
  '尉迟',
  '万俟',
  '司寇',
  '轩辕',
  '令狐',
  '钟离',
  '夏侯',
  '独孤',
  '申屠',
  '公冶',
  '太史',
  '端木',
  '赫连',
  '呼延',
  '拓跋',
  '完颜',
]);

/**
 * Extracts a boundary-aware Chinese person name starting at character offset `start`.
 */
function extractValidNameAt(
  text: string,
  start: number,
  isTriggerContext = false
): { name: string; end: number } | null {
  if (start >= text.length) return null;

  const surnameTrie = getSurnameTrie();
  let surnameLen = 0;
  if (
    start + 2 <= text.length &&
    COMPOUND_SURNAMES_SET.has(text.slice(start, start + 2))
  ) {
    surnameLen = 2;
  } else if (surnameTrie.exactMatch(text.charAt(start)) >= 0) {
    surnameLen = 1;
  } else {
    return null;
  }

  // Potential name lengths:
  // If compound surname (2 chars): 4 or 3 chars
  // If single surname (1 char): 3 or 2 chars
  const candidateLengths = surnameLen === 2 ? [4, 3] : [3, 2];

  for (const len of candidateLengths) {
    const end = start + len;
    if (end > text.length) continue;
    const candidate = text.slice(start, end);
    if (!/^[\u4e00-\u9fa5]+$/.test(candidate)) continue;
    if (PERSON_STOP_WORDS.has(candidate)) continue;

    // Check that none of the given name characters are boundary delimiters
    const givenName = candidate.slice(surnameLen);
    let hasBoundary = false;
    for (const ch of givenName) {
      if (NAME_BOUNDARY_CHARS.has(ch)) {
        hasBoundary = true;
        break;
      }
    }
    if (hasBoundary) continue;

    // Verify boundary after candidate or trigger context
    if (end < text.length) {
      const nextChar = text.charAt(end);
      const isBoundary =
        NAME_BOUNDARY_CHARS.has(nextChar) ||
        /[\s,，.。;；:：!！?？"“”'‘’()（）[\]【】、]/.test(nextChar) ||
        NARRATIVE_PERSON_TRIGGERS.some((tr) => text.startsWith(tr, end)) ||
        ORG_SUFFIXES.some((sf) => text.startsWith(sf, end)) ||
        /^[的了于在被同和等说称与向由]/.test(nextChar);

      if (isBoundary) {
        return { name: candidate, end };
      }
      if (isTriggerContext && !/[\u4e00-\u9fa5]/.test(nextChar)) {
        return { name: candidate, end };
      }
    } else {
      return { name: candidate, end };
    }
  }

  return null;
}

/**
 * Quantized BERT-NER Inference and Rule-Engine Fallback Detector
 */
export class BertNerDetector implements IPiiDetector {
  private sessionManager: OrtSessionManager;
  private ownSessionManager: boolean;
  private session: InferenceSession | null = null;
  private isFallbackMode = false;
  private isInitialized = false;
  private readonly options: BertNerOptions;
  private whitelistBus: WhitelistBus = new WhitelistBus();

  public constructor(options?: BertNerOptions) {
    this.options = {
      confidenceThreshold: 0.75,
      maxSequenceLength: 128,
      fallbackToRuleEngine: true,
      ...options,
    };
    if (options?.sessionManager) {
      this.sessionManager = options.sessionManager;
      this.ownSessionManager = false;
    } else {
      this.sessionManager = new OrtSessionManager({
        intraOpNumThreads: options?.threads ?? 2,
      });
      this.ownSessionManager = true;
    }
  }

  /** Indicates whether the detector is currently operating in fallback rule-engine mode */
  public get isFallback(): boolean {
    return this.isFallbackMode;
  }

  /**
   * Initializes the BERT-NER model session.
   * If model loading fails, automatically activates the graceful fallback engine (RSK-08).
   */
  public async init(): Promise<void> {
    if (this.isInitialized) {
      return;
    }

    if (this.options.fallbackToRuleEngine && this.options.modelPath === 'FORCE_FALLBACK') {
      this.isFallbackMode = true;
      this.isInitialized = true;
      return;
    }

    try {
      const resolvedPath =
        this.options.modelPath ??
        resolveModelFile(DEFAULT_NER_MODEL_NAME, this.options.modelDir) ??
        resolveModelFile('ner_model.onnx', this.options.modelDir);

      if (!resolvedPath) {
        if (this.options.fallbackToRuleEngine) {
          this.isFallbackMode = true;
          this.isInitialized = true;
          return;
        }
        throw new Error(
          `BERT-NER model file not found (searched for ${DEFAULT_NER_MODEL_NAME}). Provide a valid modelPath or enable fallbackToRuleEngine.`
        );
      }

      const sessionInfo = await this.sessionManager.loadSession(
        'bert_ner',
        resolvedPath,
        {
          warmup: true,
          customShape: [1, this.options.maxSequenceLength ?? 128],
        }
      );
      this.session = sessionInfo.session;
      this.isFallbackMode = false;
    } catch (err) {
      if (this.options.fallbackToRuleEngine) {
        this.isFallbackMode = true;
      } else {
        throw new Error(
          `Failed to initialize ONNX BERT-NER session: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    } finally {
      this.isInitialized = true;
    }
  }

  /**
   * Loads domain exclusion whitelist terms
   */
  public async loadWhitelist(whitelist: string[] | string): Promise<void> {
    await this.whitelistBus.loadUserWhitelist(whitelist);
  }

  /**
   * Primary entry point: detects sensitive entities across a single OCR text line.
   */
  public async detect(
    line: OcrTextLine,
    _context?: OcrTextLine[]
  ): Promise<DetectedEntity[]> {
    if (!this.isInitialized) {
      await this.init();
    }
    return this.detectText(line.text);
  }

  /**
   * Batch detection across multiple OCR lines.
   */
  public async detectBatch(
    lines: OcrTextLine[]
  ): Promise<Map<OcrTextLine, DetectedEntity[]>> {
    if (!this.isInitialized) {
      await this.init();
    }
    const results = new Map<OcrTextLine, DetectedEntity[]>();
    for (const line of lines) {
      const entities = await this.detectText(line.text);
      results.set(line, entities);
    }
    return results;
  }

  /**
   * Asynchronous detection on plain text string.
   */
  public async detectText(text: string): Promise<DetectedEntity[]> {
    if (!text || text.trim().length === 0) {
      return [];
    }

    if (!this.isInitialized) {
      await this.init();
    }

    if (!this.isFallbackMode && this.session) {
      try {
        const onnxEntities = await this.inferOnnx(text);
        if (onnxEntities.length > 0) {
          return this.whitelistBus.filterEntities(onnxEntities);
        }
      } catch {
        // In case of dynamic inference failure, smoothly degrade to rule-based extractor
      }
    }

    // Fallback rule & gazetteer inference engine
    const ruleEntities = this.detectByRuleEngine(text);
    return this.whitelistBus.filterEntities(ruleEntities);
  }

  /**
   * Synchronous detection using the rule/gazetteer fallback engine (for low-latency CPU path).
   */
  public detectTextSync(text: string): DetectedEntity[] {
    if (!text || text.trim().length === 0) {
      return [];
    }
    const entities = this.detectByRuleEngine(text);
    return this.whitelistBus.filterEntities(entities);
  }

  /**
   * Runs forward ONNX token classification inference on input text.
   */
  private async inferOnnx(text: string): Promise<DetectedEntity[]> {
    if (!this.session) {
      return [];
    }

    const maxLen = this.options.maxSequenceLength ?? 128;
    const spans = this.tokenizeText(text, maxLen);
    if (spans.length === 0) {
      return [];
    }

    const seqLen = spans.length;
    const inputIds = new BigInt64Array(maxLen);
    const attentionMask = new BigInt64Array(maxLen);
    const tokenTypeIds = new BigInt64Array(maxLen);

    for (let i = 0; i < maxLen; i++) {
      if (i < seqLen) {
        inputIds[i] = BigInt(spans[i]!.tokenId);
        attentionMask[i] = 1n;
        tokenTypeIds[i] = 0n;
      } else {
        inputIds[i] = 0n; // [PAD]
        attentionMask[i] = 0n;
        tokenTypeIds[i] = 0n;
      }
    }

    const feeds: Record<string, unknown> = {
      input_ids: createDummyTensor([1, maxLen], 'int64'),
    };
    (feeds['input_ids'] as { data: BigInt64Array }).data = inputIds;

    if (this.session.inputNames.includes('attention_mask')) {
      const maskTensor = createDummyTensor([1, maxLen], 'int64');
      (maskTensor as { data: BigInt64Array }).data = attentionMask;
      feeds['attention_mask'] = maskTensor;
    }
    if (this.session.inputNames.includes('token_type_ids')) {
      const typeTensor = createDummyTensor([1, maxLen], 'int64');
      (typeTensor as { data: BigInt64Array }).data = tokenTypeIds;
      feeds['token_type_ids'] = typeTensor;
    }

    const output = await this.session.run(feeds as Parameters<InferenceSession['run']>[0]);
    const outputName = this.session.outputNames[0] ?? 'logits';
    const logitsTensor = output[outputName];
    if (!logitsTensor) {
      return [];
    }

    return this.decodeBioLogits(text, spans, logitsTensor.data as Float32Array, logitsTensor.dims);
  }

  /**
   * Simple character-level subword tokenizer for Chinese & alphanumeric text.
   */
  private tokenizeText(text: string, maxLen: number): TokenSpan[] {
    const spans: TokenSpan[] = [];
    // [CLS] token
    spans.push({
      token: '[CLS]',
      tokenId: 101,
      startIdx: 0,
      endIdx: 0,
    });

    for (let i = 0; i < text.length; i++) {
      if (spans.length >= maxLen - 1) {
        break;
      }
      const char = text[i]!;
      const code = char.charCodeAt(0);
      spans.push({
        token: char,
        tokenId: code < 1000 ? code + 200 : code,
        startIdx: i,
        endIdx: i + 1,
      });
    }

    // [SEP] token
    spans.push({
      token: '[SEP]',
      tokenId: 102,
      startIdx: text.length,
      endIdx: text.length,
    });

    return spans;
  }

  /**
   * Decodes BIO tag sequences and maps token offsets back to entity boundaries.
   */
  private decodeBioLogits(
    text: string,
    spans: TokenSpan[],
    logits: Float32Array,
    dims: readonly number[]
  ): DetectedEntity[] {
    const numLabels = dims[2] ?? NER_LABELS.length;
    const threshold = this.options.confidenceThreshold ?? 0.75;
    const entities: DetectedEntity[] = [];

    let currentEntity: {
      type: PiiEntityType;
      startIdx: number;
      endIdx: number;
      scores: number[];
    } | null = null;

    // Tokens between [CLS] (index 0) and [SEP] (index spans.length - 1)
    for (let i = 1; i < spans.length - 1; i++) {
      const span = spans[i]!;
      const offset = i * numLabels;

      // Softmax over labels
      let maxVal = -Infinity;
      for (let l = 0; l < numLabels; l++) {
        const val = logits[offset + l] ?? 0;
        if (val > maxVal) maxVal = val;
      }
      let expSum = 0;
      const probs: number[] = new Array(numLabels);
      for (let l = 0; l < numLabels; l++) {
        const exp = Math.exp((logits[offset + l] ?? 0) - maxVal);
        probs[l] = exp;
        expSum += exp;
      }
      for (let l = 0; l < numLabels; l++) {
        probs[l] = probs[l]! / expSum;
      }

      // Best label
      let bestLabelIdx = 0;
      let bestProb = 0;
      for (let l = 0; l < numLabels; l++) {
        if (probs[l]! > bestProb) {
          bestProb = probs[l]!;
          bestLabelIdx = l;
        }
      }

      const label = NER_LABELS[bestLabelIdx] ?? 'O';

      if (label.startsWith('B-')) {
        if (currentEntity) {
          this.commitEntity(text, currentEntity, threshold, entities);
          currentEntity = null;
        }
        const tag = label.slice(2);
        const entityType = this.mapTagToEntityType(tag);
        if (entityType) {
          currentEntity = {
            type: entityType,
            startIdx: span.startIdx,
            endIdx: span.endIdx,
            scores: [bestProb],
          };
        }
      } else if (label.startsWith('I-') && currentEntity) {
        const tag = label.slice(2);
        const entityType = this.mapTagToEntityType(tag);
        if (entityType === currentEntity.type) {
          currentEntity.endIdx = span.endIdx;
          currentEntity.scores.push(bestProb);
        } else {
          this.commitEntity(text, currentEntity, threshold, entities);
          currentEntity = null;
        }
      } else {
        if (currentEntity) {
          this.commitEntity(text, currentEntity, threshold, entities);
          currentEntity = null;
        }
      }
    }

    if (currentEntity) {
      this.commitEntity(text, currentEntity, threshold, entities);
    }

    return entities;
  }

  private mapTagToEntityType(tag: string): PiiEntityType | null {
    switch (tag) {
      case 'PER':
        return PiiEntityType.PERSON;
      case 'ORG':
        return PiiEntityType.ORG;
      case 'LOC':
        return PiiEntityType.ADDRESS;
      default:
        return null;
    }
  }

  private commitEntity(
    text: string,
    ent: {
      type: PiiEntityType;
      startIdx: number;
      endIdx: number;
      scores: number[];
    },
    threshold: number,
    entities: DetectedEntity[]
  ): void {
    const avgScore =
      ent.scores.reduce((a, b) => a + b, 0) / Math.max(1, ent.scores.length);
    if (avgScore >= threshold && ent.endIdx > ent.startIdx) {
      const entityText = text.slice(ent.startIdx, ent.endIdx).trim();
      if (entityText.length > 0 && !PERSON_STOP_WORDS.has(entityText)) {
        if (ent.type === PiiEntityType.PERSON) {
          // Chinese person names: length 2 to 4
          if (entityText.length < 2 || entityText.length > 4) {
            return;
          }
          // Must be Chinese characters
          if (!/^[\u4e00-\u9fa5]+$/.test(entityText)) {
            return;
          }
          // Must start with valid Chinese surname
          if (!hasValidSurnamePrefix(entityText)) {
            return;
          }
        }
        if (ent.type === PiiEntityType.ORG) {
          if (
            entityText === '中国银行' &&
            text.slice(ent.startIdx).startsWith('中国银行保险监督管理委员会')
          ) {
            return;
          }
          // Form field labels and OCR fragments (not real organizations)
          if (
            /(?:地址|名称|代码|号码|电话|网址|邮箱|时间|日期)[:：]?$/.test(
              entityText
            ) ||
            entityText === '险公司' ||
            entityText === '险 公司'
          ) {
            return;
          }
          // Generic notices and roles
          if (
            /(?:本公司|我公司|保险人|投保人|被保险人|受益人|被保单位)$/.test(
              entityText
            )
          ) {
            return;
          }
        }
        entities.push({
          type: ent.type,
          text: entityText,
          startIdx: ent.startIdx,
          endIdx: ent.endIdx,
          confidence: Number(avgScore.toFixed(3)),
          sourceStage: 'STAGE_3_NER',
        });
      }
    }
  }

  /**
   * Rule and Trie Gazetteer Fallback Engine (TC-207, TC-208, RSK-08)
   * High-recall semantic extraction across non-formatted narrative texts.
   */
  public detectByRuleEngine(text: string): DetectedEntity[] {
    const entities: DetectedEntity[] = [];
    const occupiedRanges: Array<[number, number]> = [];

    const isOccupied = (start: number, end: number): boolean => {
      return occupiedRanges.some(
        ([s, e]) => Math.max(s, start) < Math.min(e, end)
      );
    };

    // 1. Detect Organization Entities via semantic suffixes
    for (const suffix of ORG_SUFFIXES) {
      let searchIdx = 0;
      while ((searchIdx = text.indexOf(suffix, searchIdx)) !== -1) {
        const end = searchIdx + suffix.length;
        // Search backwards to capture full organization name (up to 20 chars)
        let start = searchIdx;
        while (start > 0) {
          const prevChar = text.charAt(start - 1);
          // Stop on punctuation, whitespaces, or narrative connector words
          if (/[\s,，.。;；:：!！?？"“”'‘’()（）[\]【】、]/.test(prevChar)) {
            break;
          }
          if (
            [
              '由',
              '至',
              '到',
              '在',
              '向',
              '送',
              '等',
              '其',
              '该',
              '本',
              '贵',
              '各',
              '与',
              '和',
              '及',
              '或',
              '以',
            ].includes(prevChar)
          ) {
            break;
          }
          start--;
          if (searchIdx - start > 18) {
            break;
          }
        }

        const orgCandidate = text.slice(start, end).trim();

        // Special handling for CBIRC: "中国银行保险监督管理委员会"
        if (
          orgCandidate === '中国银行' &&
          text.slice(start).startsWith('中国银行保险监督管理委员会')
        ) {
          searchIdx = end;
          continue;
        }

        // Form field label prefixes e.g. "险公司地址：" or "公司名称："
        if (
          text.slice(end).startsWith('地址') ||
          text.slice(end).startsWith('名称') ||
          text.slice(end).startsWith('代码') ||
          text.slice(end).startsWith('电话') ||
          orgCandidate === '险公司' ||
          orgCandidate === '险 公司'
        ) {
          searchIdx = end;
          continue;
        }

        const isGenericOrg =
          [
            '本公司',
            '贵公司',
            '我公司',
            '该公司',
            '分公司',
            '支公司',
            '总公司',
            '保险公司',
            '险公司',
            '证券公司',
            '银行',
            '医院',
            '公立医院',
            '医疗机构',
            '认可医疗机构',
            '二级及以上公立医院',
          ].includes(orgCandidate) ||
          /^(?:拨|拨打|致电|联系|咨询|查询|访问)?(?:我|贵|本|该)?公司$/.test(orgCandidate) ||
          /^(任何|其他|某|有关|各|各类|该|本|贵|二级及以上|国家二级|以上|公立|上)/.test(orgCandidate) ||
          /公立医院|医疗机构/.test(orgCandidate) ||
          /(?:通知我公司|立即通知我公司|请立即通知我公司)$/.test(orgCandidate);
        // Valid organization length should be at least suffix length + 2 chars (e.g. "华为公司", "朝阳医院")
        if (
          orgCandidate.length >= suffix.length + 2 &&
          !isGenericOrg &&
          !isOccupied(start, end) &&
          !PERSON_STOP_WORDS.has(orgCandidate)
        ) {
          entities.push({
            type: PiiEntityType.ORG,
            text: orgCandidate,
            startIdx: start,
            endIdx: end,
            confidence: 0.95,
            sourceStage: 'STAGE_3_NER',
          });
          occupiedRanges.push([start, end]);
        }
        searchIdx = end;
      }
    }

    // 2. Detect Person Entities in Unstructured Narrative
    // Pattern A: Narrative role triggers (e.g. “伤者李晓峰”, “同事赵六”, “司机张强”)
    for (const trigger of NARRATIVE_PERSON_TRIGGERS) {
      let tIdx = 0;
      while ((tIdx = text.indexOf(trigger, tIdx)) !== -1) {
        const afterTriggerIdx = tIdx + trigger.length;
        let nameStart = afterTriggerIdx;
        while (
          nameStart < text.length &&
          /[\s:：]/.test(text.charAt(nameStart))
        ) {
          nameStart++;
        }

        const match = extractValidNameAt(text, nameStart, true);
        if (match && !isOccupied(nameStart, match.end)) {
          entities.push({
            type: PiiEntityType.PERSON,
            text: match.name,
            startIdx: nameStart,
            endIdx: match.end,
            confidence: 0.96,
            sourceStage: 'STAGE_3_NER',
          });
          occupiedRanges.push([nameStart, match.end]);
        }
        tIdx += trigger.length;
      }
    }

    // Pattern B: Narrative connector words (e.g. “由同事赵六送至”, “由李四陪同”, “与王五发生”)
    for (const conn of NARRATIVE_CONNECTORS) {
      let cIdx = 0;
      while ((cIdx = text.indexOf(conn, cIdx)) !== -1) {
        // Disambiguate '同': Skip when '同' is part of compound words like '合同', '共同', '相同', '如同', '同时', '同期', '同意'
        if (conn === '同') {
          if (cIdx > 0 && ['合', '共', '相', '如', '不', '赞', '认'].includes(text.charAt(cIdx - 1))) {
            cIdx += conn.length;
            continue;
          }
          if (cIdx + 1 < text.length && ['时', '期', '意', '一', '样', '胞', '行'].includes(text.charAt(cIdx + 1))) {
            cIdx += conn.length;
            continue;
          }
        }
        // Disambiguate '由': Skip when '由' is part of '理由', '由于', '由头'
        if (conn === '由') {
          if (cIdx > 0 && ['理', '事', '因', '原'].includes(text.charAt(cIdx - 1))) {
            cIdx += conn.length;
            continue;
          }
          if (cIdx + 1 < text.length && ['于'].includes(text.charAt(cIdx + 1))) {
            cIdx += conn.length;
            continue;
          }
        }
        let nameStart = cIdx + conn.length;
        for (const role of NARRATIVE_PERSON_TRIGGERS) {
          if (text.startsWith(role, nameStart)) {
            nameStart += role.length;
            break;
          }
        }
        while (
          nameStart < text.length &&
          /[\s:：]/.test(text.charAt(nameStart))
        ) {
          nameStart++;
        }

        const match = extractValidNameAt(text, nameStart, true);
        if (match && !isOccupied(nameStart, match.end)) {
          entities.push({
            type: PiiEntityType.PERSON,
            text: match.name,
            startIdx: nameStart,
            endIdx: match.end,
            confidence: 0.94,
            sourceStage: 'STAGE_3_NER',
          });
          occupiedRanges.push([nameStart, match.end]);
        }
        cIdx += conn.length;
      }
    }

    // Pattern C: Isolated names in narrative clauses starting with valid surname prefix
    const clauses = text.split(/([，。；！？\n\r]+)/);
    let cumulativeOffset = 0;

    for (const clause of clauses) {
      const clauseStart = cumulativeOffset;
      cumulativeOffset += clause.length;

      if (/^[，。；！？\n\r]+$/.test(clause) || clause.trim().length === 0) {
        continue;
      }

      for (let i = 0; i < clause.length; i++) {
        const absStart = clauseStart + i;

        // Pattern C: Isolated name must start at boundary (not in the middle of a continuous Han word)
        if (i > 0) {
          const prevChar = clause.charAt(i - 1);
          const isLeftBoundary =
            /[\s:：、,，.。;；!！?？"“”'‘’()（）[\]【】-]/.test(prevChar) ||
            ['由', '于', '至', '经', '同', '和', '与', '被', '向'].includes(prevChar);
          if (!isLeftBoundary) {
            continue; // Skip characters that are in the middle of a continuous word
          }
        }

        const match = extractValidNameAt(text, absStart);
        if (match && !isOccupied(absStart, match.end)) {
          entities.push({
            type: PiiEntityType.PERSON,
            text: match.name,
            startIdx: absStart,
            endIdx: match.end,
            confidence: 0.88,
            sourceStage: 'STAGE_3_NER',
          });
          occupiedRanges.push([absStart, match.end]);
          i += match.name.length - 1;
        }
      }
    }

    // Sort entities by starting offset
    return entities.sort((a, b) => a.startIdx - b.startIdx);
  }

  /**
   * Cleans up resources.
   */
  public async dispose(): Promise<void> {
    if (this.ownSessionManager) {
      await this.sessionManager.dispose();
    }
    this.session = null;
    this.isInitialized = false;
  }
}
