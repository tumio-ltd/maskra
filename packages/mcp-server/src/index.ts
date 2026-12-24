#!/usr/bin/env node
/**
 * Zero-Dependency MIT Local MCP Server (`@maskra/mcp-server`)
 * Implements STDIO JSON-RPC 2.0 Model Context Protocol with strict loopback isolation
 * and zero third-party supply-chain dependencies.
 * @module @maskra/mcp-server
 */

import readline from 'node:readline';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface McpToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations;
}

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
  };
}

export interface McpServerOptions {
  sidecarUrl?: string;
  bearerToken?: string;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Rejects non-loopback sidecar URLs so MCP tools never exfiltrate text over public networks. */
export function assertLoopbackSidecarUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  const normalizedHost = parsed.hostname.toLowerCase();
  if (!LOOPBACK_HOSTS.has(normalizedHost)) {
    throw new Error(
      `Zero-egress violation: MCP sidecar URL must target loopback (127.0.0.1/localhost), got "${parsed.hostname}"`
    );
  }
  return parsed.toString().replace(/\/+$/, '');
}

function scrubPiiError(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg
    .replace(/\b([1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])\b/g, '******************')
    .replace(/(?:\+?86)?(?:\s|-)?\b(1[3-9]\d{9})\b/g, '***********')
    .replace(/[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+/g, '***@***.***');
}

export const MASKRA_MCP_TOOLS: readonly McpToolDefinition[] = [
  {
    name: 'maskra_redact_text',
    description:
      'Replace sensitive PII/PHI in text with reversible semantic placeholders ([PERSON_1], [ID_CARD_1]) via local Maskra AES-256-GCM memory vault.',
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Raw text containing sensitive information' },
        sessionId: { type: 'string', description: 'Optional existing vault session ID' },
        profile: {
          type: 'string',
          enum: [
            'insurance_policy',
            'commercial_contract',
            'vat_invoice',
            'hr_resume',
            'chat_screenshot',
          ],
          description: 'Optional document rule profile',
        },
        corporateExemptionLevel: {
          type: 'string',
          enum: ['strict', 'balanced', 'permissive'],
          description: 'Corporate issuer entity exemption level',
        },
      },
      required: ['text'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: false,
    },
  },
  {
    name: 'maskra_restore_text',
    description:
      'Restore semantic placeholders back into original values using a matching local Maskra vault session ID.',
    inputSchema: {
      type: 'object',
      properties: {
        sessionId: { type: 'string', description: 'Vault session ID returned by maskra_redact_text' },
        maskedText: { type: 'string', description: 'LLM output or draft containing placeholders' },
      },
      required: ['sessionId', 'maskedText'],
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
  {
    name: 'maskra_health_check',
    description: 'Query local Maskra HTTP Sidecar health, version, and physical RSS memory usage.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
];

export function createMcpMessageHandler(options: McpServerOptions = {}) {
  const sidecarUrl = assertLoopbackSidecarUrl(
    options.sidecarUrl ?? process.env.MASKRA_SIDECAR_URL ?? 'http://127.0.0.1:8787'
  );
  const token = (options.bearerToken ?? process.env.MASKRA_SIDECAR_TOKEN ?? '').trim();

  async function callSidecar(
    method: 'GET' | 'POST',
    endpointPath: string,
    payload?: Record<string, unknown>
  ): Promise<unknown> {
    const headers: Record<string, string> = {};
    if (payload) {
      headers['Content-Type'] = 'application/json';
    }
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }

    const res = await fetch(`${sidecarUrl}${endpointPath}`, {
      method,
      headers,
      body: payload ? JSON.stringify(payload) : undefined,
    });
    const data = (await res.json()) as { ok?: boolean; error?: { message?: string } };
    if (!res.ok || data.ok === false) {
      throw new Error(data.error?.message || `Sidecar HTTP ${res.status}`);
    }
    return data;
  }

  return async function handleJsonRpc(
    request: JsonRpcRequest
  ): Promise<JsonRpcResponse | null> {
    const hasId = request.id !== undefined && request.id !== null;
    const responseId = hasId ? (request.id as string | number) : null;

    // Notifications produce no response per JSON-RPC 2.0 / MCP spec
    if (request.method === 'notifications/initialized' || !hasId) {
      return null;
    }

    try {
      switch (request.method) {
        case 'initialize':
          return {
            jsonrpc: '2.0',
            id: responseId,
            result: {
              protocolVersion: '2024-11-05',
              capabilities: { tools: {} },
              serverInfo: {
                name: 'maskra-mcp-server',
                version: '1.0.1',
              },
            },
          };

        case 'ping':
          return { jsonrpc: '2.0', id: responseId, result: {} };

        case 'tools/list':
          return {
            jsonrpc: '2.0',
            id: responseId,
            result: { tools: MASKRA_MCP_TOOLS },
          };

        case 'tools/call': {
          const params = (request.params ?? {}) as {
            name?: string;
            arguments?: Record<string, unknown>;
          };
          const toolName = params.name;
          const args = params.arguments ?? {};

          if (toolName === 'maskra_health_check') {
            const data = await callSidecar('GET', '/v1/health');
            return {
              jsonrpc: '2.0',
              id: responseId,
              result: {
                content: [{ type: 'text', text: JSON.stringify(data) }],
              },
            };
          }

          if (toolName === 'maskra_redact_text') {
            if (typeof args.text !== 'string') {
              return {
                jsonrpc: '2.0',
                id: responseId,
                result: {
                  isError: true,
                  content: [{ type: 'text', text: 'Argument "text" (string) is required' }],
                },
              };
            }
            const data = await callSidecar('POST', '/v1/vault/redact', {
              text: args.text,
              sessionId: typeof args.sessionId === 'string' ? args.sessionId : undefined,
              profile: typeof args.profile === 'string' ? args.profile : undefined,
              corporateExemptionLevel:
                typeof args.corporateExemptionLevel === 'string'
                  ? args.corporateExemptionLevel
                  : undefined,
            });
            return {
              jsonrpc: '2.0',
              id: responseId,
              result: {
                content: [{ type: 'text', text: JSON.stringify(data) }],
              },
            };
          }

          if (toolName === 'maskra_restore_text') {
            if (typeof args.sessionId !== 'string' || typeof args.maskedText !== 'string') {
              return {
                jsonrpc: '2.0',
                id: responseId,
                result: {
                  isError: true,
                  content: [
                    { type: 'text', text: 'Arguments "sessionId" and "maskedText" are required' },
                  ],
                },
              };
            }
            const data = await callSidecar('POST', '/v1/vault/restore', {
              sessionId: args.sessionId,
              maskedText: args.maskedText,
            });
            return {
              jsonrpc: '2.0',
              id: responseId,
              result: {
                content: [{ type: 'text', text: JSON.stringify(data) }],
              },
            };
          }

          return {
            jsonrpc: '2.0',
            id: responseId,
            error: {
              code: -32601,
              message: `Unknown MCP tool: ${String(toolName)}`,
            },
          };
        }

        default:
          return {
            jsonrpc: '2.0',
            id: responseId,
            error: {
              code: -32601,
              message: `Method not found: ${request.method}`,
            },
          };
      }
    } catch (err: unknown) {
      if (request.method === 'tools/call') {
        return {
          jsonrpc: '2.0',
          id: responseId,
          result: {
            isError: true,
            content: [{ type: 'text', text: scrubPiiError(err) }],
          },
        };
      }
      return {
        jsonrpc: '2.0',
        id: responseId,
        error: {
          code: -32603,
          message: scrubPiiError(err),
        },
      };
    }
  };
}

export function startStdioMcpServer(options: McpServerOptions = {}): void {
  const handleJsonRpc = createMcpMessageHandler(options);
  const rl = readline.createInterface({
    input: process.stdin,
    terminal: false,
  });

  rl.on('line', (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;

    void (async () => {
      try {
        const req = JSON.parse(trimmed) as JsonRpcRequest;
        const res = await handleJsonRpc(req);
        if (res) {
          process.stdout.write(JSON.stringify(res) + '\n');
        }
      } catch {
        const parseErr: JsonRpcResponse = {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error: invalid JSON-RPC line' },
        };
        process.stdout.write(JSON.stringify(parseErr) + '\n');
      }
    })();
  });
}

function isExecutedDirectly(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  startStdioMcpServer();
}
