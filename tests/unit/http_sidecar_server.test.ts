/**
 * Local HTTP Sidecar Daemon Integration & Security Tests (DEMO-P2-2)
 * Covers loopback security guard, Bearer token enforcement, payload cap, CSRF origin rejection,
 * /v1/health, /v1/redact, and scrubError PII sanitization.
 * @module tests/unit/http_sidecar_server.test
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  isLoopbackHost,
  resolveAllowedOrigins,
  startMaskraHttpServer,
  validateServeSecurity,
  type MaskraHttpServerHandle,
} from '../../src/cli/http-server.js';
import { runCli } from '../../src/cli/index.js';
import { SemanticVaultManager } from '../../src/core/vault/semantic-vault.js';
import type { IMaskraPipeline } from '../../src/core/types/pipeline.js';

describe('Stage P0 Local HTTP Sidecar Daemon (`maskra serve`)', () => {
  const handles: MaskraHttpServerHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const h = handles.pop();
      if (h) await h.close();
    }
  });

  function createMockPipeline(overrides?: Partial<IMaskraPipeline>): IMaskraPipeline {
    return {
      init: vi.fn().mockResolvedValue(undefined),
      redact: vi.fn().mockResolvedValue({
        redactedImageBuffer: Buffer.from('redacted-png-bytes'),
        masksAppliedCount: 2,
        auditRecord: {
          jobId: 'job-http-1',
          generatedAt: new Date().toISOString(),
          engineVersion: '0.1.0',
          sourceImage: {
            fileName: 'buffer.png',
            sha256: 'a'.repeat(64),
            width: 100,
            height: 100,
          },
          stats: {
            totalEntitiesFound: 2,
            totalMasksApplied: 2,
            entityCounts: { PERSON: 1, ID_CARD: 1 },
          },
          entities: [],
        },
      }),
      redactBatch: vi.fn() as unknown as IMaskraPipeline['redactBatch'],
      dispose: vi.fn().mockResolvedValue(undefined),
      ...overrides,
    };
  }

  it('enforces loopback-only default and requires both --allow-remote and --token for non-loopback binds', () => {
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('0.0.0.0')).toBe(false);

    expect(() => validateServeSecurity({ host: '127.0.0.1' })).not.toThrow();
    expect(() => validateServeSecurity({ host: '0.0.0.0' })).toThrow(/Refusing to bind/);
    expect(() => validateServeSecurity({ host: '0.0.0.0', allowRemote: true })).toThrow(
      /Refusing to bind/
    );
    expect(() =>
      validateServeSecurity({ host: '0.0.0.0', allowRemote: true, token: 'secret-123' })
    ).not.toThrow();
  });

  it('serves /v1/health and executes POST /v1/redact end-to-end', async () => {
    const mockPipeline = createMockPipeline();
    const handle = await startMaskraHttpServer({
      host: '127.0.0.1',
      port: 0,
      pipeline: mockPipeline,
    });
    handles.push(handle);

    const healthRes = await fetch(`${handle.url}/v1/health`);
    expect(healthRes.status).toBe(200);
    const healthJson = (await healthRes.json()) as {
      ok: boolean;
      engineReady: boolean;
      memoryRssMb: number;
    };
    expect(healthJson.ok).toBe(true);
    expect(healthJson.engineReady).toBe(true);
    expect(healthJson.memoryRssMb).toBeGreaterThan(0);

    const samplePayload = Buffer.from('fake-input-bytes').toString('base64');
    const redactRes = await fetch(`${handle.url}/v1/redact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        imageBase64: `data:image/png;base64,${samplePayload}`,
        strategy: 'pixelate',
        profile: 'insurance_policy',
      }),
    });

    expect(redactRes.status).toBe(200);
    const redactJson = (await redactRes.json()) as {
      ok: boolean;
      redactedImageBase64: string;
      masksAppliedCount: number;
      auditRecord?: { jobId: string };
    };
    expect(redactJson.ok).toBe(true);
    expect(redactJson.masksAppliedCount).toBe(2);
    expect(Buffer.from(redactJson.redactedImageBase64, 'base64').toString()).toBe(
      'redacted-png-bytes'
    );
    expect(redactJson.auditRecord?.jobId).toBe('job-http-1');
  });

  it('enforces Bearer token auth, cross-origin rejection, maxBodyBytes cap, and PII error scrubbing', async () => {
    const failingPipeline = createMockPipeline({
      redact: vi
        .fn()
        .mockRejectedValue(
          new Error('OCR crashed while processing 13812345678 ID 310101198501011234')
        ),
    });

    const handle = await startMaskraHttpServer({
      host: '127.0.0.1',
      port: 0,
      token: 'maskra-secret-token',
      maxBodyBytes: 512,
      pipeline: failingPipeline,
    });
    handles.push(handle);

    // 1. Cross-origin browser request blocked
    const corsRes = await fetch(`${handle.url}/v1/health`, {
      headers: { Origin: 'https://evil.example.com' },
    });
    expect(corsRes.status).toBe(403);

    // 2. Unauthorized write/inference request rejected
    const unauthRes = await fetch(`${handle.url}/v1/redact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: Buffer.from('x').toString('base64') }),
    });
    expect(unauthRes.status).toBe(401);

    // 3. Oversized payload capped with 413
    const bigRes = await fetch(`${handle.url}/v1/redact`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer maskra-secret-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ imageBase64: 'A'.repeat(1024) }),
    });
    expect(bigRes.status).toBe(413);

    // 4. Runtime failure scrubbed of phone & ID card numbers
    const errRes = await fetch(`${handle.url}/v1/redact`, {
      method: 'POST',
      headers: {
        Authorization: 'Bearer maskra-secret-token',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ imageBase64: Buffer.from('abc').toString('base64') }),
    });
    expect(errRes.status).toBe(500);
    const errJson = (await errRes.json()) as { ok: boolean; error: { message: string } };
    expect(errJson.ok).toBe(false);
    expect(errJson.error.message).not.toContain('13812345678');
    expect(errJson.error.message).not.toContain('310101198501011234');
  });

  it('mounts SemanticVault HTTP routes (/v1/vault/redact, /v1/vault/restore, DELETE session)', async () => {
    const vault = new SemanticVaultManager();
    const handle = await startMaskraHttpServer({
      host: '127.0.0.1',
      port: 0,
      pipeline: createMockPipeline(),
      vault,
    });
    handles.push(handle);

    const redactRes = await fetch(`${handle.url}/v1/vault/redact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: '投保人: 郑飞，联系电话: 15877954567',
      }),
    });
    expect(redactRes.status).toBe(200);
    const redactData = (await redactRes.json()) as {
      ok: boolean;
      sessionId: string;
      maskedText: string;
      entityCount: number;
    };
    expect(redactData.ok).toBe(true);
    expect(redactData.entityCount).toBe(2);
    expect(redactData.maskedText).toBe('投保人: [PERSON_1]，联系电话: [PHONE_1]');

    const restoreRes = await fetch(`${handle.url}/v1/vault/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: redactData.sessionId,
        maskedText: `Reply -> ${redactData.maskedText}`,
      }),
    });
    expect(restoreRes.status).toBe(200);
    const restoreData = (await restoreRes.json()) as { ok: boolean; restoredText: string };
    expect(restoreData.restoredText).toBe('Reply -> 投保人: 郑飞，联系电话: 15877954567');

    // Delete session and confirm subsequent restore returns 404 ERR_VAULT_SESSION_NOT_FOUND
    const delRes = await fetch(
      `${handle.url}/v1/vault/session/${encodeURIComponent(redactData.sessionId)}`,
      { method: 'DELETE' }
    );
    expect(delRes.status).toBe(200);
    expect(((await delRes.json()) as { purged: boolean }).purged).toBe(true);

    const expiredRestoreRes = await fetch(`${handle.url}/v1/vault/restore`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: redactData.sessionId,
        maskedText: redactData.maskedText,
      }),
    });
    expect(expiredRestoreRes.status).toBe(404);
    expect(((await expiredRestoreRes.json()) as { error: { code: string } }).error.code).toBe(
      'ERR_VAULT_SESSION_NOT_FOUND'
    );
  });

  it('enforces container bridge security contracts, CLI remote token fail-closed exit, and Docker isolation files', async () => {
    // 1. Container CLI fails closed when --host 0.0.0.0 --allow-remote lacks token
    const prevToken = process.env.MASKRA_SIDECAR_TOKEN;
    delete process.env.MASKRA_SIDECAR_TOKEN;
    try {
      const code = await runCli(
        ['node', 'maskra', 'serve', '--host', '0.0.0.0', '--allow-remote'],
        true
      );
      expect(code).toBe(1);
    } finally {
      if (prevToken !== undefined) process.env.MASKRA_SIDECAR_TOKEN = prevToken;
    }

    // 2. Explicit allowedCorsOrigins and health.authRequired reporting
    const origins = resolveAllowedOrigins(['https://n8n.internal:5678'], 'https://dify.internal');
    expect(origins.has('https://n8n.internal:5678')).toBe(true);
    expect(origins.has('https://dify.internal')).toBe(true);

    const handle = await startMaskraHttpServer({
      host: '127.0.0.1',
      port: 0,
      token: 'docker-bridge-token',
      allowedCorsOrigins: ['https://n8n.internal:5678'],
      pipeline: createMockPipeline(),
    });
    handles.push(handle);

    const allowedHealth = await fetch(`${handle.url}/v1/health`, {
      headers: { Origin: 'https://n8n.internal:5678' },
    });
    expect(allowedHealth.status).toBe(200);
    const healthJson = (await allowedHealth.json()) as { authRequired?: boolean };
    expect(healthJson.authRequired).toBe(true);

    // 3. Dockerfile.sidecar & docker-compose.sidecar.yml zero-egress security invariants
    const dockerfile = fs.readFileSync(
      path.resolve(process.cwd(), 'Dockerfile.sidecar'),
      'utf-8'
    );
    expect(dockerfile).toContain('USER node');
    expect(dockerfile).not.toContain('curl');
    expect(dockerfile).not.toContain('wget');
    expect(dockerfile).toContain('--allow-remote');
    expect(dockerfile).toContain("fetch('http://127.0.0.1:8787/v1/health')");

    const compose = fs.readFileSync(
      path.resolve(process.cwd(), 'docker-compose.sidecar.yml'),
      'utf-8'
    );
    expect(compose).toContain('internal: true');
    expect(compose).toContain('read_only: true');
    expect(compose).toContain('- ALL');
    expect(compose).toContain('no-new-privileges:true');
    expect(compose).toContain('MASKRA_SIDECAR_TOKEN');
  });
});
