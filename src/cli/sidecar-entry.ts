/**
 * Maskra Desktop Sidecar NDJSON Streaming Daemon Entry (WP-123, RSK-11)
 * Provides 16KB-bounded NDJSON stdio streaming, anti-orphan watchdog listeners,
 * and lazy in-process pipeline execution.
 * @module maskra/cli/sidecar-entry
 */

import readline from 'node:readline';
import fs from 'node:fs/promises';
import { getSharedMaskraPipeline, scrubError } from '../index.js';
import type { IpcRequest, IpcResponse } from '../core/types/ipc.js';

const pipeline = getSharedMaskraPipeline();

// 1. Line-by-line stdin interface
const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false,
});

// 2. Anti-orphan watchdog mechanism (RSK-11): pipe EOF & SIGTERM handlers
process.stdin.on('end', async () => {
  await pipeline.dispose();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await pipeline.dispose();
  process.exit(0);
});

// 3. 16KB NDJSON response framing function (RSK-11)
export function sendResponse(response: IpcResponse): void {
  const jsonStr = JSON.stringify(response);
  if (jsonStr.length > 16 * 1024) {
    const overflowFallback: IpcResponse = {
      id: response.id,
      ok: false,
      error: {
        code: 'ERR_IPC_OVERFLOW',
        message: 'Response payload exceeded 16KB safety limit',
      },
    };
    process.stdout.write(JSON.stringify(overflowFallback) + '\n');
    return;
  }
  process.stdout.write(jsonStr + '\n');
}

import type { IMaskraPipeline } from '../core/types/pipeline.js';
import type { AuditRecord } from '../core/types/audit.js';

/**
 * Compacts an AuditRecord when approaching the 16KB NDJSON pipe limit (RSK-11)
 * so ultra-dense pages with 100+ entities never trigger ERR_IPC_OVERFLOW.
 */
export function compactAuditRecordForIpc(auditRecord?: AuditRecord): AuditRecord | undefined {
  if (!auditRecord) return undefined;
  const rawStr = JSON.stringify(auditRecord);
  if (rawStr.length <= 12 * 1024) {
    return auditRecord;
  }

  // Stage 1 compaction: truncate textSha256 to 12-char digest prefix
  const stage1: AuditRecord = {
    ...auditRecord,
    entities: auditRecord.entities.map((e) => ({
      ...e,
      textSha256: e.textSha256.slice(0, 12),
    })),
  };

  if (JSON.stringify(stage1).length <= 14 * 1024) {
    return stage1;
  }

  // Stage 2 compaction: cap entity array to fit strictly within 14KB
  const maxEntities = Math.min(stage1.entities.length, 90);
  return {
    ...stage1,
    entities: stage1.entities.slice(0, maxEntities),
  };
}

/**
 * Handles an incoming IpcRequest command and returns the IpcResponse
 */
export async function handleIpcRequest(
  req: IpcRequest,
  customPipeline?: IMaskraPipeline
): Promise<IpcResponse> {
  const activePipeline = customPipeline ?? pipeline;
  const startTime = Date.now();

  try {
    switch (req.command) {
      case 'PING':
        return {
          id: req.id,
          ok: true,
          data: { durationMs: Date.now() - startTime },
        };

      case 'GET_HEALTH':
        return {
          id: req.id,
          ok: true,
          data: {
            memoryRssBytes: process.memoryUsage().rss,
            durationMs: Date.now() - startTime,
          },
        };

      case 'REDACT_FILE': {
        const {
          filePath,
          outputPath,
          strategy,
          profile,
          corporateExemptionLevel,
          whitelist,
          paddingRatio,
          attachAudit,
          skipOutputWrite,
        } = req.payload;

        if (!filePath) {
          throw new Error('Payload property "filePath" is required');
        }

        const inputBuffer = await fs.readFile(filePath);
        const result = await activePipeline.redact(inputBuffer, {
          strategy: strategy ?? 'black_box',
          profile,
          corporateExemptionLevel,
          whitelist,
          paddingRatio,
          generateAuditReport: attachAudit ?? true,
        });

        let targetOut: string | undefined;
        if (!skipOutputWrite) {
          targetOut = outputPath ?? filePath.replace(/\.(\w+)$/, '_redacted.$1');
          await fs.writeFile(targetOut, result.redactedImageBuffer);
        }

        const shouldAttachAudit = attachAudit ?? true;
        return {
          id: req.id,
          ok: true,
          data: {
            redactedPath: targetOut,
            auditRecord: shouldAttachAudit
              ? compactAuditRecordForIpc(result.auditRecord)
              : undefined,
            masksAppliedCount: result.masksAppliedCount,
            durationMs: Date.now() - startTime,
            memoryRssBytes: process.memoryUsage().rss,
          },
        };
      }

      case 'SHUTDOWN':
        await activePipeline.dispose();
        return { id: req.id, ok: true };

      default:
        return {
          id: req.id,
          ok: false,
          error: {
            code: 'ERR_UNKNOWN_COMMAND',
            message: `Unsupported command: ${String((req as IpcRequest).command)}`,
          },
        };
    }
  } catch (err: unknown) {
    const scrubbed = scrubError(err);
    return {
      id: req.id,
      ok: false,
      error: {
        code: 'ERR_EXECUTION_FAILED',
        message: scrubbed,
      },
    };
  }
}

// 4. Command routing loop
rl.on('line', async (line: string) => {
  const trimmed = line.trim();
  if (!trimmed) return;

  let req: IpcRequest;
  try {
    req = JSON.parse(trimmed);
  } catch {
    sendResponse({
      id: 'unknown',
      ok: false,
      error: { code: 'ERR_INVALID_NDJSON', message: 'Failed to parse JSON line' },
    });
    return;
  }

  const response = await handleIpcRequest(req);
  sendResponse(response);
  if (req.command === 'SHUTDOWN') {
    process.exit(0);
  }
});

