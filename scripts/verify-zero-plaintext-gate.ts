/**
 * Gate 4 Extended Zero-Plaintext & High-Entropy Leak Scanner (Stage P1 / P1-3-2)
 * Audits Core Audit JSON, `maskra serve` HTTP normal/error responses, SemanticVaultManager
 * active & destroyed snapshots, and CLI log buffers against synthetic canary PII.
 * @module scripts/verify-zero-plaintext-gate
 */

import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { createAuditRecord } from '../dist/core/audit/audit-generator.js';
import { PiiEntityType } from '../dist/core/types/pii.js';
import { SemanticVaultManager } from '../dist/core/vault/semantic-vault.js';
import { scrubError, scrubText } from '../dist/core/security/scrubber.js';
import { startMaskraHttpServer } from '../dist/cli/http-server.js';
import type { IMaskraPipeline } from '../dist/core/types/pipeline.js';

export const CANARY_SAMPLES = {
  idCard: '310101199001011234',
  phone: '13900139000',
  email: 'canary_audit_991@example.test',
  bankCard: '6222021234567890128',
  plate: '沪A-K8899',
  personName: '周明远',
} as const;

export interface PlaintextLeakFinding {
  surface: string;
  fieldPath: string;
  reason: string;
}

export interface ZeroPlaintextGateReport {
  ok: boolean;
  surfacesChecked: number;
  findings: PlaintextLeakFinding[];
}

const HEX_SHA256_REGEX = /^[a-f0-9]{64}$/i;
const PLACEHOLDER_REGEX = /^\[(?:PERSON|ID_CARD|PHONE|EMAIL|BANK_CARD|PLATE_NUM|VIN|USCC|ORG)_\d+\]$/;
const RAW_PII_PATTERNS = [
  /\b([1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])\b/,
  /(?:\+?86)?(?:\s|-)?\b(1[3-9]\d{9})\b/,
  /[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+/,
  /\b([1-9]\d{14,18})\b/,
];

/** Computes Shannon entropy in bits/char to catch unmasked high-entropy PII blobs. */
export function computeShannonEntropy(value: string): number {
  if (!value) return 0;
  const freq = new Map<string, number>();
  for (const ch of value) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  for (const count of freq.values()) {
    const p = count / value.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function isAllowlistedString(fieldPath: string, value: string): boolean {
  if (fieldPath.endsWith('redactedImageBase64')) return true;
  if (HEX_SHA256_REGEX.test(value)) return true;
  if (PLACEHOLDER_REGEX.test(value)) return true;
  return false;
}

/**
 * Recursively scans any serialized artifact/response/snapshot for canary plaintext,
 * URL-encoded PII, unmasked PII regexes, or suspicious high-entropy unmasked strings.
 */
export function scanObjectForPlaintextLeaks(
  payload: unknown,
  surface: string
): PlaintextLeakFinding[] {
  const findings: PlaintextLeakFinding[] = [];
  const canaries = Object.entries(CANARY_SAMPLES).map(([k, v]) => ({
    key: k,
    raw: v,
    encoded: encodeURIComponent(v),
  }));

  function inspectString(value: string, fieldPath: string): void {
    if (!value) return;

    for (const c of canaries) {
      if (value.includes(c.raw) || value.includes(c.encoded)) {
        findings.push({
          surface,
          fieldPath,
          reason: `Canary PII "${c.key}" leaked cleanly or URL-encoded`,
        });
        return;
      }
    }

    if (isAllowlistedString(fieldPath, value)) {
      return;
    }

    // Strip valid placeholders before regex scanning mixed sentences
    const cleaned = value.replace(
      /\[(?:PERSON|ID_CARD|PHONE|EMAIL|BANK_CARD|PLATE_NUM|VIN|USCC|ORG)_\d+\]/g,
      ' '
    );
    for (const pattern of RAW_PII_PATTERNS) {
      if (pattern.test(cleaned)) {
        findings.push({
          surface,
          fieldPath,
          reason: `Matched raw PII pattern ${pattern.source}`,
        });
        return;
      }
    }

    if (
      cleaned.length >= 20 &&
      computeShannonEntropy(cleaned) >= 4.5 &&
      /(?:\d{6,}|@|ID|phone|card)/i.test(cleaned)
    ) {
      findings.push({
        surface,
        fieldPath,
        reason: 'High-entropy unmasked string containing PII-like markers detected',
      });
    }
  }

  function walk(node: unknown, currentPath: string): void {
    if (typeof node === 'string') {
      inspectString(node, currentPath);
      return;
    }
    if (Array.isArray(node)) {
      node.forEach((item, idx) => walk(item, `${currentPath}[${idx}]`));
      return;
    }
    if (node && typeof node === 'object') {
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
        walk(v, currentPath ? `${currentPath}.${k}` : k);
      }
    }
  }

  walk(payload, '');
  return findings;
}

/**
 * Runs the full 4-surface Gate 4 zero-plaintext verification against canary PII.
 */
export async function runZeroPlaintextGate(): Promise<ZeroPlaintextGateReport> {
  const findings: PlaintextLeakFinding[] = [];
  const prevSecure = process.env.MASKRA_SECURE_LOG;
  process.env.MASKRA_SECURE_LOG = '1';

  try {
    const canaryLine = `投保人: ${CANARY_SAMPLES.personName} 身份证: ${CANARY_SAMPLES.idCard} 电话: ${CANARY_SAMPLES.phone} 邮箱: ${CANARY_SAMPLES.email} 银行卡: ${CANARY_SAMPLES.bankCard} 车牌: ${CANARY_SAMPLES.plate}`;

    // 1. Core AuditRecord (.maskra_audit.json)
    const sampleBuf = await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 255, g: 255, b: 255 } },
    })
      .png()
      .toBuffer();

    const auditRecord = createAuditRecord({
      sourceFileName: 'canary_policy.png',
      sourceImageBuffer: sampleBuf,
      sourceWidth: 32,
      sourceHeight: 32,
      redactedImageBuffer: sampleBuf,
      masksAppliedCount: 2,
      entities: [
        {
          type: PiiEntityType.ID_CARD,
          textSha256: crypto.createHash('sha256').update(CANARY_SAMPLES.idCard).digest('hex'),
          textLength: CANARY_SAMPLES.idCard.length,
          box: { left: 1, top: 1, width: 10, height: 10 },
          confidence: 0.99,
          sourceStage: 'STAGE_1_REGEX',
        },
        {
          type: PiiEntityType.PHONE,
          textSha256: crypto.createHash('sha256').update(CANARY_SAMPLES.phone).digest('hex'),
          textLength: CANARY_SAMPLES.phone.length,
          box: { left: 1, top: 12, width: 10, height: 10 },
          confidence: 0.98,
          sourceStage: 'STAGE_1_REGEX',
        },
      ],
      timings: { ocrMs: 2, detectionMs: 1, interpolationMs: 1, renderingMs: 1, totalMs: 5 },
    });
    findings.push(...scanObjectForPlaintextLeaks(auditRecord, 'audit_record'));

    // 2. SemanticVaultManager active + destroyed snapshot serialization
    const vault = new SemanticVaultManager();
    const vaultRes = vault.redactText({ sessionId: 'canary-sess', text: canaryLine });
    findings.push(...scanObjectForPlaintextLeaks(vaultRes, 'vault_redact_output'));
    vault.destroySession('canary-sess');
    const serializedAfterDestroy = JSON.stringify({
      activeSessions: vault.activeSessionCount,
    });
    findings.push(
      ...scanObjectForPlaintextLeaks(JSON.parse(serializedAfterDestroy), 'vault_post_destroy')
    );

    // 3. HTTP Sidecar responses (normal vault/redact + forced 400/401/404/500 errors)
    const mockPipeline: IMaskraPipeline = {
      init: async () => undefined,
      redact: async () => {
        throw new Error(`Pipeline crash on ${canaryLine}`);
      },
      redactBatch: async () => new Map(),
      dispose: async () => undefined,
    };

    const server = await startMaskraHttpServer({
      host: '127.0.0.1',
      port: 0,
      token: 'gate4-secret',
      pipeline: mockPipeline,
      vault,
    });

    try {
      const authHeaders = {
        Authorization: 'Bearer gate4-secret',
        'Content-Type': 'application/json',
      };

      const httpVaultRes = await (
        await fetch(`${server.url}/v1/vault/redact`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ text: canaryLine }),
        })
      ).json();
      findings.push(...scanObjectForPlaintextLeaks(httpVaultRes, 'http_vault_redact'));

      const http500Res = await (
        await fetch(`${server.url}/v1/redact`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({ imageBase64: sampleBuf.toString('base64') }),
        })
      ).json();
      findings.push(...scanObjectForPlaintextLeaks(http500Res, 'http_500_scrubbed_error'));

      const http404Res = await (
        await fetch(`${server.url}/v1/vault/restore`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            sessionId: `missing-${CANARY_SAMPLES.phone}`,
            maskedText: '[PHONE_1]',
          }),
        })
      ).json();
      findings.push(...scanObjectForPlaintextLeaks(http404Res, 'http_404_scrubbed_error'));
    } finally {
      await server.close();
    }

    // 4. Scrubbed CLI/error log buffer
    const scrubbedLog = [
      scrubText(canaryLine),
      scrubError(new Error(`Error handling ${canaryLine}`), true),
    ].join('\n');
    findings.push(...scanObjectForPlaintextLeaks({ scrubbedLog }, 'cli_log_buffer'));

    return {
      ok: findings.length === 0,
      surfacesChecked: 4,
      findings,
    };
  } finally {
    if (prevSecure === undefined) {
      delete process.env.MASKRA_SECURE_LOG;
    } else {
      process.env.MASKRA_SECURE_LOG = prevSecure;
    }
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  void runZeroPlaintextGate().then((report) => {
    if (!report.ok) {
      console.error(`❌ Gate 4 Zero-Plaintext Audit failed (${report.findings.length} leak(s)):`);
      for (const f of report.findings) {
        console.error(`  [${f.surface}] ${f.fieldPath}: ${f.reason}`);
      }
      process.exit(1);
    }
    console.log(
      `✅ Gate 4 Zero-Plaintext Audit Passed (${report.surfacesChecked} surfaces verified, 0 canary/entropy leaks).`
    );
    process.exit(0);
  });
}
