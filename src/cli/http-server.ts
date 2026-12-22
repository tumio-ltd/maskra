/**
 * Zero-Dependency Local HTTP Sidecar Daemon (`maskra serve`)
 * Exposes loopback-restricted REST endpoints for n8n-nodes-maskra, Dify, and local tooling.
 * @module maskra/cli/http-server
 */

import http from 'node:http';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { getSharedMaskraPipeline } from '../core/pipeline/maskra-pipeline.js';
import type { IMaskraPipeline, PipelineOptions } from '../core/types/pipeline.js';
import type { MaskStrategy, PiiEntityType } from '../core/types/pii.js';

export type CorporateExemptionLevel = NonNullable<PipelineOptions['corporateExemptionLevel']>;
import { scrubError } from '../core/security/scrubber.js';
import {
  getSharedSemanticVault,
  SemanticVaultError,
} from '../core/vault/semantic-vault.js';
import { MASKRA_VERSION } from '../index.js';

export const DEFAULT_HTTP_HOST = '127.0.0.1';
export const DEFAULT_HTTP_PORT = 8787;
export const DEFAULT_MAX_BODY_BYTES = 32 * 1024 * 1024;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '::ffff:127.0.0.1']);

export interface VaultHttpAdapter {
  redactText(input: {
    text: string;
    sessionId?: string;
    profile?: string;
    corporateExemptionLevel?: CorporateExemptionLevel;
    entities?: PiiEntityType[];
    ttlSeconds?: number;
  }): {
    sessionId: string;
    maskedText: string;
    entityCount: number;
    placeholderSummary: Array<{ placeholder: string; type: PiiEntityType; count: number }>;
  };
  restoreText(input: { sessionId: string; maskedText: string }): {
    restoredText: string;
    replacedCount: number;
  };
  destroySession(sessionId: string): boolean;
}

export interface MaskraHttpServerOptions {
  host?: string;
  port?: number;
  token?: string;
  allowRemote?: boolean;
  allowedCorsOrigins?: string[];
  maxBodyBytes?: number;
  pipeline?: IMaskraPipeline;
  vault?: VaultHttpAdapter;
}

export interface MaskraHttpServerHandle {
  server: http.Server;
  url: string;
  host: string;
  port: number;
  close(): Promise<void>;
}

/** Returns true strictly for loopback bind addresses. */
export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  return LOOPBACK_HOSTS.has(normalized);
}

/** Enforces loopback-only default and requires both `--allow-remote` and `--token` for non-loopback binds. */
export function validateServeSecurity(options: {
  host: string;
  allowRemote?: boolean;
  token?: string;
}): void {
  if (isLoopbackHost(options.host)) {
    return;
  }
  if (!options.allowRemote || !options.token || options.token.trim().length === 0) {
    throw new Error(
      `Refusing to bind non-loopback host "${options.host}" without both --allow-remote and a non-empty --token`
    );
  }
}

class HttpRequestError extends Error {
  public readonly statusCode: number;
  public readonly code: string;

  constructor(statusCode: number, code: string, message: string) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

function constantTimeTokenMatch(expectedToken: string, authHeader?: string): boolean {
  if (!authHeader) return false;
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) return false;

  const expectedDigest = crypto.createHash('sha256').update(expectedToken, 'utf8').digest();
  const actualDigest = crypto.createHash('sha256').update(match[1].trim(), 'utf8').digest();
  return crypto.timingSafeEqual(expectedDigest, actualDigest);
}

export function resolveAllowedOrigins(
  explicit?: string[],
  envValue = process.env.MASKRA_CORS_ALLOW_ORIGINS
): Set<string> {
  const entries = [
    ...(explicit ?? []),
    ...(envValue ? envValue.split(',') : []),
  ]
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return new Set(entries);
}

function isAllowedOrigin(
  originHeader?: string,
  extraAllowedOrigins?: Set<string>
): boolean {
  // Server-to-server calls (e.g. Docker Compose n8n / MCP sidecar bridge) omit Origin header
  if (!originHeader) return true;
  if (originHeader === 'null' || originHeader.startsWith('tauri://')) return true;
  if (extraAllowedOrigins && extraAllowedOrigins.has(originHeader)) return true;
  try {
    const parsed = new URL(originHeader);
    return isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

function sendJson(
  res: http.ServerResponse,
  statusCode: number,
  body: unknown,
  closeConnection = false
): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload, 'utf8'),
    'Cache-Control': 'no-store',
    ...(closeConnection ? { Connection: 'close' } : {}),
  });
  res.end(payload);
}

async function readJsonBody(
  req: http.IncomingMessage,
  maxBodyBytes: number
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  for await (const rawChunk of req) {
    const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
    totalBytes += chunk.length;
    if (totalBytes > maxBodyBytes) {
      throw new HttpRequestError(
        413,
        'ERR_PAYLOAD_TOO_LARGE',
        `Request payload exceeded ${maxBodyBytes} bytes limit`
      );
    }
    chunks.push(chunk);
  }

  const rawText = Buffer.concat(chunks).toString('utf8').trim();
  if (!rawText) {
    return {};
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new HttpRequestError(400, 'ERR_BAD_JSON', 'Malformed JSON request body');
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpRequestError(400, 'ERR_INVALID_INPUT', 'JSON body must be an object');
  }
  return parsed as Record<string, unknown>;
}

function decodeBase64Image(raw: string): Buffer {
  const cleaned = raw.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '').trim();
  if (!cleaned) {
    throw new HttpRequestError(400, 'ERR_INVALID_INPUT', 'imageBase64 cannot be empty');
  }
  const buf = Buffer.from(cleaned, 'base64');
  if (buf.length === 0) {
    throw new HttpRequestError(400, 'ERR_INVALID_INPUT', 'Invalid base64 image payload');
  }
  return buf;
}

/**
 * Starts the local HTTP Sidecar Daemon and returns its server handle with bound port/URL.
 */
export async function startMaskraHttpServer(
  options: MaskraHttpServerOptions = {}
): Promise<MaskraHttpServerHandle> {
  const host = options.host ?? DEFAULT_HTTP_HOST;
  const port = options.port ?? DEFAULT_HTTP_PORT;
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES;
  const token = options.token?.trim() || undefined;
  const startedAt = Date.now();

  validateServeSecurity({ host, allowRemote: options.allowRemote, token });

  const pipeline = options.pipeline ?? getSharedMaskraPipeline();
  const vault = options.vault ?? getSharedSemanticVault();
  const extraAllowedOrigins = resolveAllowedOrigins(options.allowedCorsOrigins);

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${host}:${port}`);
    const pathname = reqUrl.pathname;
    const method = (req.method || 'GET').toUpperCase();

    try {
      const origin = typeof req.headers.origin === 'string' ? req.headers.origin : undefined;
      if (!isAllowedOrigin(origin, extraAllowedOrigins)) {
        throw new HttpRequestError(403, 'ERR_ORIGIN_FORBIDDEN', 'Cross-origin browser requests are not allowed');
      }

      // Liveness endpoint remains accessible for local health checks
      if (method === 'GET' && pathname === '/v1/health') {
        const rssMb = Math.round((process.memoryUsage().rss / (1024 * 1024)) * 10) / 10;
        sendJson(res, 200, {
          ok: true,
          version: MASKRA_VERSION,
          memoryRssMb: rssMb,
          engineReady: true,
          authRequired: Boolean(token),
          uptimeSec: Math.round((Date.now() - startedAt) / 1000),
        });
        return;
      }

      if (token && !constantTimeTokenMatch(token, req.headers.authorization)) {
        throw new HttpRequestError(401, 'ERR_UNAUTHORIZED', 'Missing or invalid Bearer token');
      }

      if (method === 'POST' && pathname === '/v1/redact') {
        const startTime = Date.now();
        const body = await readJsonBody(req, maxBodyBytes);
        if (typeof body.imageBase64 !== 'string') {
          throw new HttpRequestError(
            400,
            'ERR_INVALID_INPUT',
            'Field "imageBase64" (base64 string) is required'
          );
        }

        const inputBuffer = decodeBase64Image(body.imageBase64);
        const result = await pipeline.redact(inputBuffer, {
          strategy: (body.strategy as MaskStrategy | undefined) ?? 'black_box',
          profile: typeof body.profile === 'string' ? body.profile : undefined,
          corporateExemptionLevel:
            (body.corporateExemptionLevel as CorporateExemptionLevel | undefined) ?? 'balanced',
          whitelist: Array.isArray(body.whitelist)
            ? body.whitelist.filter((v): v is string => typeof v === 'string')
            : undefined,
          paddingRatio:
            typeof body.paddingRatio === 'number' && Number.isFinite(body.paddingRatio)
              ? body.paddingRatio
              : undefined,
          generateAuditReport:
            typeof body.attachAudit === 'boolean' ? body.attachAudit : true,
        });

        sendJson(res, 200, {
          ok: true,
          redactedImageBase64: result.redactedImageBuffer.toString('base64'),
          masksAppliedCount: result.masksAppliedCount,
          auditRecord: result.auditRecord,
          durationMs: Date.now() - startTime,
        });
        return;
      }

      if (method === 'POST' && pathname === '/v1/vault/redact') {
        const body = await readJsonBody(req, maxBodyBytes);
        if (typeof body.text !== 'string') {
          throw new HttpRequestError(400, 'ERR_INVALID_INPUT', 'Field "text" (string) is required');
        }
        const vaultResult = vault.redactText({
          text: body.text,
          sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
          profile: typeof body.profile === 'string' ? body.profile : undefined,
          corporateExemptionLevel:
            body.corporateExemptionLevel as CorporateExemptionLevel | undefined,
          entities: Array.isArray(body.entities)
            ? (body.entities as PiiEntityType[])
            : undefined,
          ttlSeconds:
            typeof body.ttlSeconds === 'number' && Number.isFinite(body.ttlSeconds)
              ? body.ttlSeconds
              : undefined,
        });
        sendJson(res, 200, { ok: true, ...vaultResult });
        return;
      }

      if (method === 'POST' && pathname === '/v1/vault/restore') {
        const body = await readJsonBody(req, maxBodyBytes);
        if (typeof body.sessionId !== 'string' || typeof body.maskedText !== 'string') {
          throw new HttpRequestError(
            400,
            'ERR_INVALID_INPUT',
            'Fields "sessionId" and "maskedText" are required'
          );
        }
        const restored = vault.restoreText({
          sessionId: body.sessionId,
          maskedText: body.maskedText,
        });
        sendJson(res, 200, { ok: true, ...restored });
        return;
      }

      const deleteMatch = pathname.match(/^\/v1\/vault\/session\/([^/]+)$/);
      if (method === 'DELETE' && deleteMatch?.[1]) {
        const sessionId = decodeURIComponent(deleteMatch[1]);
        const purged = vault.destroySession(sessionId);
        sendJson(res, 200, { ok: true, purged });
        return;
      }

      throw new HttpRequestError(404, 'ERR_NOT_FOUND', `Route not found: ${method} ${pathname}`);
    } catch (err: unknown) {
      if (err instanceof SemanticVaultError) {
        sendJson(res, 404, {
          ok: false,
          error: { code: err.code, message: scrubError(err) },
        });
        return;
      }
      if (err instanceof HttpRequestError) {
        const shouldClose = err.statusCode === 413;
        sendJson(
          res,
          err.statusCode,
          {
            ok: false,
            error: { code: err.code, message: scrubError(err) },
          },
          shouldClose
        );
        if (shouldClose) {
          res.once('finish', () => {
            if (!req.destroyed) req.destroy();
          });
        }
        return;
      }
      sendJson(res, 500, {
        ok: false,
        error: { code: 'ERR_INTERNAL', message: scrubError(err) },
      });
    }
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });

  const addr = server.address() as AddressInfo;
  const boundPort = addr?.port ?? port;
  const displayHost = host.includes(':') ? `[${host}]` : host;

  return {
    server,
    host,
    port: boundPort,
    url: `http://${displayHost}:${boundPort}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
