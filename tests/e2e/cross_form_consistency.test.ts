/**
 * Centralized Cross-Form Consistency Acceptance Test Suite (WP-127.2, DoD 2)
 * Asserts 100% identical redaction pixel hashes, bounding box coordinates,
 * and cryptographic audit fingerprints across all 4 Maskra product delivery forms:
 * 1. Maskra Core SDK (pipeline.redact)
 * 2. Maskra CLI (runCli with --input / --output)
 * 3. Maskra Desktop Tauri Sidecar (handleIpcRequest with REDACT_FILE)
 * 4. Maskra n8n Community Node (Maskra.execute)
 * @module tests/e2e/cross_form_consistency.test
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn } from 'node:child_process';
import * as readline from 'node:readline';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as crypto from 'node:crypto';
import sharp from 'sharp';
import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { getSharedMaskraPipeline } from 'maskra';

import { MaskraPipeline } from '../../src/core/pipeline/maskra-pipeline.js';
import { runCli } from '../../src/cli/index.js';
import { handleIpcRequest } from '../../src/cli/sidecar-entry.js';
import { startMaskraHttpServer } from '../../src/cli/http-server.js';
import { Maskra as N8nMaskraNode } from '../../packages/n8n-nodes-maskra/nodes/Maskra/Maskra.node.js';
import type { IOcrEngine } from '../../src/core/types/ocr.js';
import type { AuditRecord } from '../../src/core/types/audit.js';
import { PiiEntityType } from '../../src/core/types/pii.js';
import { formatAuditReportPath } from '../../src/core/audit/audit-generator.js';

describe('WP-127.2 Cross-Form Consistency Acceptance Suite (DoD 2)', () => {
  const testWorkspaceDir = path.resolve(process.cwd(), 'tests/fixtures/tmp_e2e_cross_form');
  const inputFilePath = path.join(testWorkspaceDir, 'benchmark_input_policy.png');
  const cliOutputPath = path.join(testWorkspaceDir, 'cli_output.png');
  const cliAuditPath = formatAuditReportPath(cliOutputPath);
  const sidecarOutputPath = path.join(testWorkspaceDir, 'sidecar_output.png');

  const baseWidth = 1200;
  const baseHeight = 1600;

  let rawImageBuffer: Buffer;
  let pipeline: MaskraPipeline;

  beforeAll(async () => {
    await fs.mkdir(testWorkspaceDir, { recursive: true });

    // Generate deterministic benchmark policy document
    rawImageBuffer = await sharp({
      create: {
        width: baseWidth,
        height: baseHeight,
        channels: 3,
        background: { r: 248, g: 249, b: 250 },
      },
    })
      .png()
      .toBuffer();

    await fs.writeFile(inputFilePath, rawImageBuffer);

    // Standardized Mock OCR Engine guaranteeing deterministic token coordinates
    const mockOcrEngine: IOcrEngine = {
      init: async () => {},
      dispose: async () => {},
      recognize: async () => ({
        lines: [
          {
            text: '中国平安财产保险股份有限公司 电子保险单',
            confidence: 0.99,
            bbox: { left: 100, top: 120, width: 620, height: 35 },
            polygon: [
              { x: 100, y: 120 },
              { x: 720, y: 120 },
              { x: 720, y: 155 },
              { x: 100, y: 155 },
            ],
          },
          {
            text: '投保人：张祥 身份证：110101199003072391',
            confidence: 0.995,
            bbox: { left: 100, top: 220, width: 600, height: 35 },
            polygon: [
              { x: 100, y: 220 },
              { x: 700, y: 220 },
              { x: 700, y: 255 },
              { x: 100, y: 255 },
            ],
          },
          {
            text: '联系电话：13800138000 保单号码：POL-2026-987654',
            confidence: 0.99,
            bbox: { left: 100, top: 320, width: 650, height: 35 },
            polygon: [
              { x: 100, y: 320 },
              { x: 750, y: 320 },
              { x: 750, y: 355 },
              { x: 100, y: 355 },
            ],
          },
        ],
        imageWidth: baseWidth,
        imageHeight: baseHeight,
        durationMs: 12,
      }),
    };

    pipeline = new MaskraPipeline({ ocrEngine: mockOcrEngine });
  });

  afterAll(async () => {
    if (pipeline) {
      await pipeline.dispose();
    }
    // Clean up temporary workspace directory
    await fs.rm(testWorkspaceDir, { recursive: true, force: true });
    sharp.cache(false);
  });

  it('should guarantee 100% fingerprint consistency across SDK, CLI, Sidecar, and n8n', async () => {
    const whitelistCarrier = '中国平安财产保险股份有限公司';
    const whitelistFilePath = path.join(testWorkspaceDir, 'whitelist.json');
    await fs.writeFile(whitelistFilePath, JSON.stringify([whitelistCarrier]), 'utf-8');

    const sharedConfig = {
      strategy: 'black_box' as const,
      profile: 'insurance_policy',
      corporateExemptionLevel: 'strict' as const,
      whitelist: [whitelistCarrier],
      paddingRatio: 0.04,
      generateAuditReport: true,
    };

    // ==========================================
    // 1. Form 1: Maskra Core SDK Execution
    // ==========================================
    const sdkResult = await pipeline.redact(rawImageBuffer, sharedConfig);
    const sdkRedactedBuffer = sdkResult.redactedImageBuffer;
    const sdkAudit = sdkResult.auditRecord as AuditRecord;

    expect(sdkAudit).toBeDefined();
    const sdkImageHash = crypto.createHash('sha256').update(sdkRedactedBuffer).digest('hex');

    // ==========================================
    // 2. Form 2: Maskra CLI Execution
    // ==========================================
    const cliExitCode = await runCli(
      [
        'node',
        'maskra',
        '-i',
        inputFilePath,
        '-o',
        cliOutputPath,
        '--profile',
        'insurance_policy',
        '--strategy',
        'black_box',
        '--corporate-exemption-level',
        'strict',
        '--whitelist',
        whitelistFilePath,
        '--padding-ratio',
        '0.04',
        '--report',
      ],
      true,
      pipeline
    );

    expect(cliExitCode).toBe(0);
    const cliRedactedBuffer = await fs.readFile(cliOutputPath);
    const cliAudit: AuditRecord = JSON.parse(await fs.readFile(cliAuditPath, 'utf-8'));
    const cliImageHash = crypto.createHash('sha256').update(cliRedactedBuffer).digest('hex');

    // ==========================================
    // 3. Form 3: Maskra Desktop Tauri Sidecar Execution
    // ==========================================
    const sidecarResponse = await handleIpcRequest(
      {
        id: 'req_sidecar_cross_form',
        command: 'REDACT_FILE',
        payload: {
          filePath: inputFilePath,
          outputPath: sidecarOutputPath,
          strategy: 'black_box',
          profile: 'insurance_policy',
          corporateExemptionLevel: 'strict',
          whitelist: [whitelistCarrier],
          paddingRatio: 0.04,
          attachAudit: true,
        },
      },
      pipeline
    );

    expect(sidecarResponse.ok).toBe(true);
    const sidecarRedactedBuffer = await fs.readFile(sidecarOutputPath);
    const sidecarAudit = sidecarResponse.data?.auditRecord as AuditRecord;
    expect(sidecarAudit).toBeDefined();
    const sidecarImageHash = crypto
      .createHash('sha256')
      .update(sidecarRedactedBuffer)
      .digest('hex');

    // ==========================================
    // 4. Form 4: Maskra n8n Community Node Execution (Zero-Dep HTTP Sidecar)
    // ==========================================
    const httpServer = await startMaskraHttpServer({
      host: '127.0.0.1',
      port: 0,
      pipeline: pipeline as unknown as ReturnType<typeof getSharedMaskraPipeline>,
    });

    const n8nNode = new N8nMaskraNode();
    const mockN8nItems: INodeExecutionData[] = [
      {
        json: { documentId: 'POLICY-E2E-001' },
        binary: {
          data: {
            data: rawImageBuffer.toString('base64'),
            mimeType: 'image/png',
            fileName: 'benchmark_input_policy.png',
          },
        },
      },
    ];

    let n8nBinaryOutputBuffer: Buffer | null = null;
    const mockN8nContext: Partial<IExecuteFunctions> = {
      getInputData: () => mockN8nItems,
      getNodeParameter: (paramName: string, _itemIndex?: number, fallback?: unknown) => {
        const params: Record<string, unknown> = {
          operation: 'redactImage',
          sidecarUrl: httpServer.url,
          bearerToken: '',
          binaryPropertyName: 'data',
          strategy: 'black_box',
          profile: 'insurance_policy',
          corporateExemptionLevel: 'strict',
          whitelist: whitelistCarrier,
          paddingRatio: 0.04,
          attachAudit: true,
        };
        return paramName in params ? params[paramName] : fallback;
      },
      helpers: {
        getBinaryDataBuffer: async () => rawImageBuffer,
        prepareBinaryData: async (buf: Buffer) => {
          n8nBinaryOutputBuffer = buf;
          return {
            data: buf.toString('base64'),
            mimeType: 'image/png',
            fileName: 'benchmark_input_policy_redacted.png',
          };
        },
        httpRequest: async (opts: {
          url: string;
          method?: string;
          headers?: Record<string, string>;
          body?: unknown;
        }) => {
          const res = await fetch(opts.url, {
            method: opts.method ?? 'GET',
            headers: opts.headers,
            body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
          });
          return {
            statusCode: res.status,
            body: await res.json(),
          };
        },
      } as unknown as IExecuteFunctions['helpers'],
      continueOnFail: () => false,
      getNode: () => ({} as unknown as ReturnType<IExecuteFunctions['getNode']>),
    } as unknown as IExecuteFunctions;

    let n8nExecutionResult: INodeExecutionData[][];
    try {
      n8nExecutionResult = await n8nNode.execute.call(mockN8nContext as IExecuteFunctions);
    } finally {
      await httpServer.close();
    }

    expect(n8nExecutionResult).toBeDefined();
    expect(n8nExecutionResult[0]).toBeDefined();
    expect(n8nExecutionResult[0]![0]).toBeDefined();
    expect(n8nBinaryOutputBuffer).not.toBeNull();

    const n8nRedactedBuffer = n8nBinaryOutputBuffer!;
    const n8nAudit = n8nExecutionResult[0]![0]!.json.maskraAudit as unknown as AuditRecord;
    expect(n8nAudit).toBeDefined();
    const n8nImageHash = crypto.createHash('sha256').update(n8nRedactedBuffer).digest('hex');

    // ==========================================
    // VERIFICATION 1: 100% Bit-level Pixel Equivalence
    // ==========================================
    expect(sdkImageHash).toBe(cliImageHash);
    expect(cliImageHash).toBe(sidecarImageHash);
    expect(sidecarImageHash).toBe(n8nImageHash);

    // ==========================================
    // VERIFICATION 2: Audit Fingerprint Equivalence
    // ==========================================
    // 2.1 Source Image Cryptographic Hash
    expect(sdkAudit.sourceImage.sha256).toBe(cliAudit.sourceImage.sha256);
    expect(cliAudit.sourceImage.sha256).toBe(sidecarAudit.sourceImage.sha256);
    expect(sidecarAudit.sourceImage.sha256).toBe(n8nAudit.sourceImage.sha256);

    // 2.2 Aggregate Statistics
    expect(sdkAudit.stats.totalEntitiesFound).toBe(cliAudit.stats.totalEntitiesFound);
    expect(cliAudit.stats.totalEntitiesFound).toBe(sidecarAudit.stats.totalEntitiesFound);
    expect(sidecarAudit.stats.totalEntitiesFound).toBe(n8nAudit.stats.totalEntitiesFound);

    expect(sdkAudit.stats.totalMasksApplied).toBe(cliAudit.stats.totalMasksApplied);
    expect(cliAudit.stats.totalMasksApplied).toBe(sidecarAudit.stats.totalMasksApplied);
    expect(sidecarAudit.stats.totalMasksApplied).toBe(n8nAudit.stats.totalMasksApplied);

    // 2.3 Individual Entity Cryptographic Details & Coordinates
    const totalEntities = sdkAudit.entities.length;
    expect(cliAudit.entities.length).toBe(totalEntities);
    expect(sidecarAudit.entities.length).toBe(totalEntities);
    expect(n8nAudit.entities.length).toBe(totalEntities);

    for (let i = 0; i < totalEntities; i++) {
      const eSdk = sdkAudit.entities[i]!;
      const eCli = cliAudit.entities[i]!;
      const eSidecar = sidecarAudit.entities[i]!;
      const eN8n = n8nAudit.entities[i]!;

      // Entity type match
      expect(eCli.type).toBe(eSdk.type);
      expect(eSidecar.type).toBe(eSdk.type);
      expect(eN8n.type).toBe(eSdk.type);

      // Plaintext SHA256 match
      expect(eCli.textSha256).toBe(eSdk.textSha256);
      expect(eSidecar.textSha256).toBe(eSdk.textSha256);
      expect(eN8n.textSha256).toBe(eSdk.textSha256);

      // Text length match
      expect(eCli.textLength).toBe(eSdk.textLength);
      expect(eSidecar.textLength).toBe(eSdk.textLength);
      expect(eN8n.textLength).toBe(eSdk.textLength);

      // Bounding box physical coordinate 100% exact match
      expect(eCli.box).toEqual(eSdk.box);
      expect(eSidecar.box).toEqual(eSdk.box);
      expect(eN8n.box).toEqual(eSdk.box);
    }

    // ==========================================
    // VERIFICATION 3: Zero-Plaintext Rule Compliance
    // ==========================================
    const allAudits = [sdkAudit, cliAudit, sidecarAudit, n8nAudit];
    for (const audit of allAudits) {
      for (const ent of audit.entities) {
        expect((ent as Record<string, unknown>).text).toBeUndefined();
        expect((ent as Record<string, unknown>).rawText).toBeUndefined();
        expect(ent.textSha256).toMatch(/^[a-f0-9]{64}$/);
      }
    }

    // ==========================================
    // VERIFICATION 4: Carrier Exemption Invariant
    // ==========================================
    for (const audit of allAudits) {
      const carrierMasks = audit.entities.filter((e) => e.type === PiiEntityType.ORG);
      expect(carrierMasks).toHaveLength(0);
    }
  });

  it('verifies Form 5 joint E2E: Live HTTP Sidecar + n8n Vault Redact + spawned STDIO @maskra/mcp-server roundtrip', async () => {
    const server = await startMaskraHttpServer({
      host: '127.0.0.1',
      port: 0,
      pipeline: pipeline as unknown as ReturnType<typeof getSharedMaskraPipeline>,
    });

    const mcpEntry = path.resolve(process.cwd(), 'packages/mcp-server/dist/index.js');
    const child = spawn(process.execPath, [mcpEntry], {
      env: {
        ...process.env,
        MASKRA_SIDECAR_URL: server.url,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    const rl = readline.createInterface({ input: child.stdout });
    const pending = new Map<number, (msg: Record<string, unknown>) => void>();
    rl.on('line', (line) => {
      const parsed = JSON.parse(line) as { id?: number } & Record<string, unknown>;
      if (typeof parsed.id === 'number') {
        const resolve = pending.get(parsed.id);
        if (resolve) {
          pending.delete(parsed.id);
          resolve(parsed);
        }
      }
    });

    const sendRpc = (id: number, method: string, params?: Record<string, unknown>) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`STDIO MCP timeout on ${method}`));
        }, 5000);
        pending.set(id, (msg) => {
          clearTimeout(timer);
          resolve(msg);
        });
        child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
      });

    try {
      // 1. STDIO MCP initialize & tools/list
      const initRes = await sendRpc(1, 'initialize', {});
      expect((initRes.result as { serverInfo: { name: string } }).serverInfo.name).toBe(
        'maskra-mcp-server'
      );

      const toolsRes = await sendRpc(2, 'tools/list');
      const tools = (toolsRes.result as { tools: Array<{ name: string }> }).tools;
      expect(tools.map((t) => t.name)).toEqual([
        'maskra_redact_text',
        'maskra_restore_text',
        'maskra_health_check',
      ]);

      // 2. STDIO MCP health check hitting live HTTP Sidecar
      const healthRes = await sendRpc(3, 'tools/call', {
        name: 'maskra_health_check',
        arguments: {},
      });
      const healthText = (
        healthRes.result as { content: Array<{ text: string }> }
      ).content[0]!.text;
      expect(JSON.parse(healthText)).toMatchObject({ ok: true, authRequired: false });

      // 3. n8n Node vaultRedactText -> live HTTP Sidecar -> STDIO MCP maskra_restore_text
      const sensitiveText = 'Insured ID: 310101198108120313, Phone: 13800138000';
      const n8nNode = new N8nMaskraNode();
      const n8nCtx: Partial<IExecuteFunctions> = {
        getInputData: () => [{ json: { text: sensitiveText } }],
        getNodeParameter: (name: string, _idx?: number, fallback?: unknown) => {
          const map: Record<string, unknown> = {
            operation: 'vaultRedactText',
            sidecarUrl: server.url,
            bearerToken: '',
            profile: 'insurance_policy',
            corporateExemptionLevel: 'balanced',
            inputText: sensitiveText,
            sessionId: '',
          };
          return name in map ? map[name] : fallback;
        },
        helpers: {
          httpRequest: async (opts: {
            url: string;
            method?: string;
            headers?: Record<string, string>;
            body?: unknown;
          }) => {
            const res = await fetch(opts.url, {
              method: opts.method ?? 'GET',
              headers: opts.headers,
              body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
            });
            return {
              statusCode: res.status,
              body: await res.json(),
            };
          },
        } as unknown as IExecuteFunctions['helpers'],
        continueOnFail: () => false,
        getNode: () => ({} as unknown as ReturnType<IExecuteFunctions['getNode']>),
      };

      const n8nOut = await n8nNode.execute.call(n8nCtx as IExecuteFunctions);
      const sessionId = n8nOut[0]![0]!.json.sessionId as string;
      const maskedText = n8nOut[0]![0]!.json.maskedText as string;
      expect(sessionId).toBeTruthy();
      expect(maskedText).not.toContain('310101198108120313');
      expect(maskedText).not.toContain('13800138000');

      const restoreRes = await sendRpc(4, 'tools/call', {
        name: 'maskra_restore_text',
        arguments: { sessionId, maskedText: `Confirmed -> ${maskedText}` },
      });
      const restorePayload = JSON.parse(
        (restoreRes.result as { content: Array<{ text: string }> }).content[0]!.text
      ) as { restoredText: string };
      expect(restorePayload.restoredText).toBe(`Confirmed -> ${sensitiveText}`);
    } finally {
      rl.close();
      child.kill();
      await server.close();
    }
  });
});
