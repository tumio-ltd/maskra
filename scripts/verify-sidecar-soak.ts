/**
 * Gate 3 Extended HTTP Sidecar Daemon Long-Running Memory Soak Runner (Stage P1 / P1-3-2)
 * Benchmarks concurrent `/v1/redact` + `/v1/vault/redact` + `/v1/vault/restore` + TTL pruning
 * and asserts RSS < 512MB, bounded steady-state growth, 0 HTTP 5xx, and 0 leaked sessions.
 * @module scripts/verify-sidecar-soak
 */

import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { startMaskraHttpServer } from '../dist/cli/http-server.js';
import { SemanticVaultManager } from '../dist/core/vault/semantic-vault.js';
import type { IMaskraPipeline } from '../dist/core/types/pipeline.js';

export interface SoakRunOptions {
  cycles?: number;
  durationMinutes?: number;
  maxRssMb?: number;
  maxSteadyDriftMb?: number;
}

export interface SoakRunReport {
  ok: boolean;
  cyclesCompleted: number;
  baselineRssMb: number;
  midpointRssMb: number;
  finalRssMb: number;
  peakRssMb: number;
  steadyDriftMb: number;
  http5xxCount: number;
  activeSessionsAfterPrune: number;
  durationMs: number;
}

function currentRssMb(): number {
  return Math.round((process.memoryUsage().rss / (1024 * 1024)) * 100) / 100;
}

export async function runSidecarSoak(options: SoakRunOptions = {}): Promise<SoakRunReport> {
  const cycles = options.cycles ?? 200;
  const maxRssMb = options.maxRssMb ?? 512;
  const maxSteadyDriftMb = options.maxSteadyDriftMb ?? 32;
  const durationLimitMs =
    options.durationMinutes && options.durationMinutes > 0
      ? options.durationMinutes * 60 * 1000
      : null;

  const startMs = Date.now();
  const sampleBuf = await sharp({
    create: { width: 24, height: 24, channels: 3, background: { r: 240, g: 240, b: 240 } },
  })
    .png()
    .toBuffer();
  const sampleBase64 = sampleBuf.toString('base64');

  const vault = new SemanticVaultManager({ defaultTtlSeconds: 60, maxSessions: 500 });
  const pipeline: IMaskraPipeline = {
    init: async () => undefined,
    redact: async () => ({
      redactedImageBuffer: sampleBuf,
      masksAppliedCount: 1,
      auditRecord: undefined,
    }),
    redactBatch: async () => new Map(),
    dispose: async () => undefined,
  };

  const server = await startMaskraHttpServer({
    host: '127.0.0.1',
    port: 0,
    token: 'soak-bench-token',
    pipeline,
    vault,
  });

  const headers = {
    Authorization: 'Bearer soak-bench-token',
    'Content-Type': 'application/json',
  };

  let http5xxCount = 0;
  let baselineRssMb = currentRssMb();
  let midpointRssMb = baselineRssMb;
  let peakRssMb = baselineRssMb;
  let cyclesCompleted = 0;

  async function runOneCycle(idx: number): Promise<void> {
    const [vaultRedactRes, imgRedactRes, ttlRes] = await Promise.all([
      fetch(`${server.url}/v1/vault/redact`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          text: `Client Zhang San phone 1380013${String(idx % 10000).padStart(4, '0')}`,
        }),
      }),
      fetch(`${server.url}/v1/redact`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ imageBase64: sampleBase64, attachAudit: false }),
      }),
      fetch(`${server.url}/v1/vault/redact`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          sessionId: `ttl-${idx}`,
          text: 'ID 310101199001011234',
          ttlSeconds: 1,
        }),
      }),
    ]);

    if (vaultRedactRes.status >= 500) http5xxCount++;
    if (imgRedactRes.status >= 500) http5xxCount++;
    if (ttlRes.status >= 500) http5xxCount++;

    const vaultData = (await vaultRedactRes.json()) as { sessionId: string; maskedText: string };
    await imgRedactRes.arrayBuffer();
    await ttlRes.arrayBuffer();

    const restoreRes = await fetch(`${server.url}/v1/vault/restore`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        sessionId: vaultData.sessionId,
        maskedText: vaultData.maskedText,
      }),
    });
    if (restoreRes.status >= 500) http5xxCount++;
    await restoreRes.arrayBuffer();

    const delRes = await fetch(
      `${server.url}/v1/vault/session/${encodeURIComponent(vaultData.sessionId)}`,
      { method: 'DELETE', headers }
    );
    if (delRes.status >= 500) http5xxCount++;
    await delRes.arrayBuffer();
  }

  try {
    // Warm up JIT, sharp pools, and HTTP keep-alive sockets before baseline measurement
    const warmupCycles = Math.min(25, Math.max(5, Math.floor(cycles * 0.1)));
    for (let w = 0; w < warmupCycles; w++) {
      await runOneCycle(100000 + w);
    }
    baselineRssMb = currentRssMb();
    peakRssMb = baselineRssMb;

    for (let i = 0; i < cycles; i++) {
      if (durationLimitMs !== null && Date.now() - startMs >= durationLimitMs) {
        break;
      }

      await runOneCycle(i);
      cyclesCompleted++;
      const rss = currentRssMb();
      if (rss > peakRssMb) peakRssMb = rss;
      if (i === Math.floor(cycles / 2)) midpointRssMb = rss;
    }

    // Verify expired short-TTL sessions purge completely without leak
    vault.pruneExpired(Date.now() + 5_000);
    await new Promise((r) => setTimeout(r, 20));
    const activeSessionsAfterPrune = vault.activeSessionCount;
    const finalRssMb = currentRssMb();
    if (finalRssMb > peakRssMb) peakRssMb = finalRssMb;
    const steadyDriftMb = Math.round((finalRssMb - midpointRssMb) * 100) / 100;

    const ok =
      peakRssMb < maxRssMb &&
      steadyDriftMb <= maxSteadyDriftMb &&
      http5xxCount === 0 &&
      activeSessionsAfterPrune === 0;

    return {
      ok,
      cyclesCompleted,
      baselineRssMb,
      midpointRssMb,
      finalRssMb,
      peakRssMb,
      steadyDriftMb,
      http5xxCount,
      activeSessionsAfterPrune,
      durationMs: Date.now() - startMs,
    };
  } finally {
    await server.close();
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  const args = process.argv.slice(2);
  const minsIdx = args.indexOf('--minutes');
  const cyclesIdx = args.indexOf('--cycles');
  const durationMinutes =
    minsIdx !== -1 && args[minsIdx + 1]
      ? Number.parseFloat(args[minsIdx + 1]!)
      : Number.parseFloat(process.env.MASKRA_SOAK_MINUTES ?? '60');
  const cycles =
    cyclesIdx !== -1 && args[cyclesIdx + 1]
      ? Number.parseInt(args[cyclesIdx + 1]!, 10)
      : Math.max(200, Math.round(durationMinutes * 100));

  void runSidecarSoak({ cycles, durationMinutes }).then((report) => {
    console.log(JSON.stringify(report, null, 2));
    process.exit(report.ok ? 0 : 1);
  });
}
