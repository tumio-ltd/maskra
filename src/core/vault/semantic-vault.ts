/**
 * In-Memory AES-256-GCM Reversible Semantic Placeholder Vault (Stage P0 / DEC-14)
 * Guarantees Zero-Disk Plaintext Persistence, deterministic intra-session placeholders,
 * HMAC-indexed deduplication, and explicit key zeroing on expiry or session destruction.
 * @module maskra/core/vault/semantic-vault
 */

import crypto from 'node:crypto';
import { RegexPiiEngine } from '../pii/regex/engine.js';
import { AnchorTrieDetector } from '../pii/anchors/anchor-trie-arbiter.js';
import { disambiguateCorporateEntities } from '../pii/srl/semantic-role-labeler.js';
import { getSharedWhitelistBus, WhitelistBus } from '../pii/whitelist/whitelist-bus.js';
import { resolveProfile } from '../profile/index.js';
import { PiiEntityType, type DetectedEntity } from '../types/pii.js';
import type { PipelineOptions } from '../types/pipeline.js';

export type VaultCorporateExemptionLevel = NonNullable<
  PipelineOptions['corporateExemptionLevel']
>;

export interface VaultRedactOptions {
  text: string;
  sessionId?: string;
  profile?: string;
  corporateExemptionLevel?: VaultCorporateExemptionLevel;
  entities?: PiiEntityType[];
  ttlSeconds?: number;
  whitelist?: string[];
}

export interface VaultPlaceholderStat {
  placeholder: string;
  type: PiiEntityType;
  count: number;
}

export interface VaultRedactResult {
  sessionId: string;
  maskedText: string;
  entityCount: number;
  placeholderSummary: VaultPlaceholderStat[];
}

export interface VaultRestoreResult {
  restoredText: string;
  replacedCount: number;
}

interface EncryptedVaultEntry {
  type: PiiEntityType;
  placeholder: string;
  iv: Buffer;
  authTag: Buffer;
  ciphertext: Buffer;
}

interface VaultSession {
  id: string;
  key: Buffer;
  expiresAtMs: number;
  typeCounters: Map<PiiEntityType, number>;
  digestToPlaceholder: Map<string, string>;
  entries: Map<string, EncryptedVaultEntry>;
}

export interface SemanticVaultOptions {
  defaultTtlSeconds?: number;
  maxSessions?: number;
  whitelistBus?: WhitelistBus;
}

const PLACEHOLDER_TOKEN_REGEX = /\[[A-Z][A-Z0-9_]*_\d+\]/g;
const DEFAULT_TTL_SECONDS = 1800; // 30 minutes
const DEFAULT_MAX_SESSIONS = 256;

/**
 * Runs Maskra's synchronous cascade PII detection line-by-line on plain text.
 * Reuses RegexPiiEngine, AnchorTrieDetector, WhitelistBus, and Corporate SRL disambiguation.
 */
export function detectTextPiiEntities(
  text: string,
  options: {
    profile?: string;
    corporateExemptionLevel?: VaultCorporateExemptionLevel;
    entities?: PiiEntityType[];
    whitelist?: string[];
    whitelistBus?: WhitelistBus;
  } = {}
): DetectedEntity[] {
  if (!text) return [];

  const profile = resolveProfile(options.profile);
  const regexEngine = new RegexPiiEngine(options.whitelist);
  const anchorDetector = new AnchorTrieDetector();
  const baseWhitelist = options.whitelistBus ?? getSharedWhitelistBus();

  const targetEntities = options.entities ?? profile?.activeEntities;
  const shouldRunSrl = profile ? profile.enableCorporateSRL !== false : true;
  const results: DetectedEntity[] = [];

  let offset = 0;
  const lines = text.split('\n');

  for (const rawLine of lines) {
    const lineText = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    const lineEntities: DetectedEntity[] = [];

    // Stage 1: High-precision Regex
    for (const ent of regexEngine.detectText(lineText)) {
      if (!targetEntities || targetEntities.includes(ent.type)) {
        lineEntities.push(ent);
      }
    }

    // Stage 2: Anchor + Surname/Gazetteer Trie
    for (const ent of anchorDetector.detectSync(lineText)) {
      if (targetEntities && !targetEntities.includes(ent.type)) continue;
      const overlaps = lineEntities.some(
        (e) => Math.max(e.startIdx, ent.startIdx) < Math.min(e.endIdx, ent.endIdx)
      );
      if (!overlaps) {
        lineEntities.push(ent);
      }
    }

    // Stage 4: Corporate SRL disambiguation & issuer exemptions
    if (shouldRunSrl && options.corporateExemptionLevel !== 'permissive') {
      const srlResults = disambiguateCorporateEntities(lineText, baseWhitelist);
      for (const srl of srlResults) {
        if (!srl.isExempt) {
          if (targetEntities && !targetEntities.includes(srl.entity.type)) continue;
          const overlapIdx = lineEntities.findIndex(
            (e) =>
              Math.max(e.startIdx, srl.entity.startIdx) <
              Math.min(e.endIdx, srl.entity.endIdx)
          );
          if (overlapIdx === -1) {
            lineEntities.push(srl.entity);
          } else {
            const existing = lineEntities[overlapIdx]!;
            const srlLen = srl.entity.endIdx - srl.entity.startIdx;
            const existingLen = existing.endIdx - existing.startIdx;
            if (srlLen > existingLen) {
              lineEntities[overlapIdx] = srl.entity;
            }
          }
        } else {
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
    }

    // Project line-relative offsets to global document offsets
    for (const ent of lineEntities) {
      if (ent.endIdx > ent.startIdx && ent.text.length > 0) {
        results.push({
          ...ent,
          startIdx: offset + ent.startIdx,
          endIdx: offset + ent.endIdx,
        });
      }
    }

    offset += rawLine.length + 1;
  }

  // Global non-overlapping sort by start index ascending (longer span wins ties)
  results.sort((a, b) => a.startIdx - b.startIdx || b.endIdx - a.endIdx);
  const deduped: DetectedEntity[] = [];
  let cursor = -1;
  for (const ent of results) {
    if (ent.startIdx >= cursor) {
      deduped.push(ent);
      cursor = ent.endIdx;
    }
  }
  return deduped;
}

export class SemanticVaultError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Session-scoped AES-256-GCM memory vault for reversible LLM prompt sanitization.
 */
export class SemanticVaultManager {
  private readonly defaultTtlSeconds: number;
  private readonly maxSessions: number;
  private readonly whitelistBus?: WhitelistBus;
  private readonly sessions = new Map<string, VaultSession>();

  constructor(options: SemanticVaultOptions = {}) {
    this.defaultTtlSeconds = options.defaultTtlSeconds ?? DEFAULT_TTL_SECONDS;
    this.maxSessions = options.maxSessions ?? DEFAULT_MAX_SESSIONS;
    this.whitelistBus = options.whitelistBus;
  }

  public get activeSessionCount(): number {
    this.pruneExpired();
    return this.sessions.size;
  }

  private wipeSession(session: VaultSession): void {
    session.key.fill(0);
    for (const entry of session.entries.values()) {
      entry.ciphertext.fill(0);
      entry.iv.fill(0);
      entry.authTag.fill(0);
    }
    session.entries.clear();
    session.digestToPlaceholder.clear();
    session.typeCounters.clear();
  }

  public pruneExpired(nowMs = Date.now()): number {
    let purged = 0;
    for (const [id, session] of this.sessions.entries()) {
      if (nowMs >= session.expiresAtMs) {
        this.wipeSession(session);
        this.sessions.delete(id);
        purged++;
      }
    }
    return purged;
  }

  private getOrCreateSession(sessionId?: string, ttlSeconds?: number): VaultSession {
    const now = Date.now();
    this.pruneExpired(now);

    const ttlMs =
      Math.max(1, ttlSeconds ?? this.defaultTtlSeconds) * 1000;

    if (sessionId) {
      const existing = this.sessions.get(sessionId);
      if (existing) {
        existing.expiresAtMs = now + ttlMs;
        return existing;
      }
    }

    // Evict oldest session if capacity cap reached
    if (this.sessions.size >= this.maxSessions) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey) {
        const oldest = this.sessions.get(oldestKey);
        if (oldest) this.wipeSession(oldest);
        this.sessions.delete(oldestKey);
      }
    }

    const id = sessionId || `vault_${crypto.randomUUID()}`;
    const created: VaultSession = {
      id,
      key: crypto.randomBytes(32),
      expiresAtMs: now + ttlMs,
      typeCounters: new Map(),
      digestToPlaceholder: new Map(),
      entries: new Map(),
    };
    this.sessions.set(id, created);
    return created;
  }

  private storeOrReusePlaceholder(
    session: VaultSession,
    type: PiiEntityType,
    plaintext: string
  ): string {
    const hmacKey = crypto
      .createHmac('sha256', session.key)
      .update(`${type}:${plaintext}`, 'utf8')
      .digest('hex');

    const existing = session.digestToPlaceholder.get(hmacKey);
    if (existing) {
      return existing;
    }

    const nextIdx = (session.typeCounters.get(type) ?? 0) + 1;
    session.typeCounters.set(type, nextIdx);
    const placeholder = `[${type}_${nextIdx}]`;

    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', session.key, iv);
    cipher.setAAD(Buffer.from(`${session.id}|${placeholder}`, 'utf8'));
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();

    session.digestToPlaceholder.set(hmacKey, placeholder);
    session.entries.set(placeholder, {
      type,
      placeholder,
      iv,
      authTag,
      ciphertext: encrypted,
    });

    return placeholder;
  }

  private decryptPlaceholder(session: VaultSession, entry: EncryptedVaultEntry): string {
    const decipher = crypto.createDecipheriv('aes-256-gcm', session.key, entry.iv);
    decipher.setAAD(Buffer.from(`${session.id}|${entry.placeholder}`, 'utf8'));
    decipher.setAuthTag(entry.authTag);
    const decrypted = Buffer.concat([decipher.update(entry.ciphertext), decipher.final()]);
    return decrypted.toString('utf8');
  }

  /**
   * Replaces detected sensitive spans with session-deterministic placeholders while
   * storing only AES-256-GCM encrypted entries in volatile memory.
   */
  public redactText(options: VaultRedactOptions): VaultRedactResult {
    const session = this.getOrCreateSession(options.sessionId, options.ttlSeconds);
    const entities = detectTextPiiEntities(options.text, {
      profile: options.profile,
      corporateExemptionLevel: options.corporateExemptionLevel,
      entities: options.entities,
      whitelist: options.whitelist,
      whitelistBus: this.whitelistBus,
    });

    if (entities.length === 0) {
      return {
        sessionId: session.id,
        maskedText: options.text,
        entityCount: 0,
        placeholderSummary: [],
      };
    }

    const usageCounts = new Map<string, { type: PiiEntityType; count: number }>();
    const replacements: Array<{ startIdx: number; endIdx: number; placeholder: string }> = [];

    for (const ent of entities) {
      const placeholder = this.storeOrReusePlaceholder(session, ent.type, ent.text);
      replacements.push({
        startIdx: ent.startIdx,
        endIdx: ent.endIdx,
        placeholder,
      });
      const stat = usageCounts.get(placeholder) ?? { type: ent.type, count: 0 };
      stat.count++;
      usageCounts.set(placeholder, stat);
    }

    // Splice from back to front so earlier character indices stay valid
    let masked = options.text;
    for (let i = replacements.length - 1; i >= 0; i--) {
      const rep = replacements[i]!;
      masked = masked.slice(0, rep.startIdx) + rep.placeholder + masked.slice(rep.endIdx);
    }

    const placeholderSummary: VaultPlaceholderStat[] = Array.from(usageCounts.entries()).map(
      ([placeholder, stat]) => ({
        placeholder,
        type: stat.type,
        count: stat.count,
      })
    );

    return {
      sessionId: session.id,
      maskedText: masked,
      entityCount: replacements.length,
      placeholderSummary,
    };
  }

  /**
   * Restores semantic placeholders back to original plaintext values strictly within matching session.
   */
  public restoreText(options: { sessionId: string; maskedText: string }): VaultRestoreResult {
    this.pruneExpired();
    const session = this.sessions.get(options.sessionId);
    if (!session) {
      throw new SemanticVaultError(
        'ERR_VAULT_SESSION_NOT_FOUND',
        `Vault session "${options.sessionId}" was not found or has expired`
      );
    }

    let replacedCount = 0;
    const restoredText = options.maskedText.replace(PLACEHOLDER_TOKEN_REGEX, (token) => {
      const entry = session.entries.get(token);
      if (!entry) {
        return token;
      }
      replacedCount++;
      return this.decryptPlaceholder(session, entry);
    });

    return { restoredText, replacedCount };
  }

  public destroySession(sessionId: string): boolean {
    const existing = this.sessions.get(sessionId);
    if (!existing) return false;
    this.wipeSession(existing);
    this.sessions.delete(sessionId);
    return true;
  }

  public destroyAll(): void {
    for (const session of this.sessions.values()) {
      this.wipeSession(session);
    }
    this.sessions.clear();
  }
}

let sharedVaultManager: SemanticVaultManager | null = null;

export function getSharedSemanticVault(): SemanticVaultManager {
  if (!sharedVaultManager) {
    sharedVaultManager = new SemanticVaultManager();
  }
  return sharedVaultManager;
}
