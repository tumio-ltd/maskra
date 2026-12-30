/**
 * MIT Verified Community Packages Tests (n8n-nodes-maskra & @maskra/mcp-server)
 * Enforces zero runtime dependencies, MIT licensing, zero CJK UI strings, and live HTTP round-trips.
 * @module tests/unit/n8n_and_mcp_packages.test
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IExecuteFunctions, INodeExecutionData } from 'n8n-workflow';
import { Maskra as N8nMaskraNode } from '../../packages/n8n-nodes-maskra/nodes/Maskra/Maskra.node.js';
import {
  assertLoopbackSidecarUrl,
  createMcpMessageHandler,
  MASKRA_MCP_TOOLS,
} from '../../packages/mcp-server/src/index.js';
import {
  startMaskraHttpServer,
  type MaskraHttpServerHandle,
} from '../../src/cli/http-server.js';
import { SemanticVaultManager } from '../../src/core/vault/semantic-vault.js';
import type { IMaskraPipeline } from '../../src/core/types/pipeline.js';

describe('Stage P0 MIT Zero-Dependency Ecosystem Packages', () => {
  const rootDir = path.resolve(import.meta.dirname, '../../');
  const handles: MaskraHttpServerHandle[] = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const h = handles.pop();
      if (h) await h.close();
    }
  });

  it('enforces MIT license, zero runtime deps, zero fs/env imports, and zero CJK in n8n-nodes-maskra', async () => {
    const pkgPath = path.join(rootDir, 'packages/n8n-nodes-maskra/package.json');
    const pkg = JSON.parse(await fs.readFile(pkgPath, 'utf-8')) as {
      license?: string;
      type?: string;
      dependencies?: Record<string, string>;
      author?: { name?: string; email?: string };
      homepage?: string;
      publishConfig?: { provenance?: boolean };
    };
    expect(pkg.license).toBe('MIT');
    // n8n community node loader uses CommonJS require() in isolation to resolve peer n8n-workflow
    expect(pkg.type).not.toBe('module');
    expect(pkg.dependencies).toEqual({});
    expect(pkg.author?.email).toBe('developer@tumio.site');
    expect(pkg.homepage).toContain('https://github.com/tumio-ltd/maskra');
    expect(pkg.publishConfig?.provenance).toBe(true);

    const nodeSrc = await fs.readFile(
      path.join(rootDir, 'packages/n8n-nodes-maskra/nodes/Maskra/Maskra.node.ts'),
      'utf-8'
    );
    expect(nodeSrc).not.toMatch(/[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/);
    expect(nodeSrc).not.toMatch(/from\s+['"]maskra['"]/);
    expect(nodeSrc).not.toMatch(/from\s+['"]sharp['"]/);
    expect(nodeSrc).not.toMatch(/node:fs|process\.env/);
    expect(nodeSrc).not.toMatch(/\bfetch\s*\(/);
    expect(nodeSrc).toContain('this.helpers.httpRequest(');
  });

  it('executes n8n Vault Redact & Restore operations cleanly over local HTTP Sidecar', async () => {
    const vault = new SemanticVaultManager();
    const mockPipeline: IMaskraPipeline = {
      init: vi.fn().mockResolvedValue(undefined),
      redact: vi.fn(),
      redactBatch: vi.fn() as unknown as IMaskraPipeline['redactBatch'],
      dispose: vi.fn().mockResolvedValue(undefined),
    };
    const server = await startMaskraHttpServer({
      host: '127.0.0.1',
      port: 0,
      pipeline: mockPipeline,
      vault,
    });
    handles.push(server);

    const node = new N8nMaskraNode();
    const createCtx = (params: Record<string, unknown>, items: INodeExecutionData[]) =>
      ({
        getInputData: () => items,
        getNodeParameter: (name: string, _idx: number, fallback?: unknown) =>
          name in params ? params[name] : fallback,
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
        },
        continueOnFail: () => false,
        getNode: () => ({} as ReturnType<IExecuteFunctions['getNode']>),
      }) as unknown as IExecuteFunctions;

    const redacted = await node.execute.call(
      createCtx(
        {
          operation: 'vaultRedactText',
          sidecarUrl: server.url,
          inputText: 'Client phone: 15877954567, email: test@maskra.dev',
          profile: 'commercial_contract',
        },
        [{ json: { raw: true } }]
      )
    );

    const outJson = redacted[0]![0]!.json as {
      sessionId: string;
      maskedText: string;
      entityCount: number;
    };
    expect(outJson.entityCount).toBe(2);
    expect(outJson.maskedText).toBe('Client phone: [PHONE_1], email: [EMAIL_1]');

    const restored = await node.execute.call(
      createCtx(
        {
          operation: 'vaultRestoreText',
          sidecarUrl: server.url,
          sessionId: outJson.sessionId,
          maskedText: `Draft reply for ${outJson.maskedText}`,
        },
        [{ json: { reply: true } }]
      )
    );

    expect((restored[0]![0]!.json as { restoredText: string }).restoredText).toBe(
      'Draft reply for Client phone: 15877954567, email: test@maskra.dev'
    );
  });

  it('enforces MIT license, zero runtime deps, loopback lock, and full JSON-RPC MCP flow on @maskra/mcp-server', async () => {
    const mcpPkg = JSON.parse(
      await fs.readFile(path.join(rootDir, 'packages/mcp-server/package.json'), 'utf-8')
    ) as { license?: string; dependencies?: Record<string, string> };
    expect(mcpPkg.license).toBe('MIT');
    expect(mcpPkg.dependencies).toEqual({});

    expect(MASKRA_MCP_TOOLS.every((t) => t.annotations.openWorldHint === false)).toBe(true);
    expect(MASKRA_MCP_TOOLS.every((t) => t.annotations.destructiveHint === false)).toBe(true);
    expect(() => assertLoopbackSidecarUrl('https://remote.example.com:8787')).toThrow(
      /Zero-egress violation/
    );

    const vault = new SemanticVaultManager();
    const mockPipeline: IMaskraPipeline = {
      init: vi.fn().mockResolvedValue(undefined),
      redact: vi.fn(),
      redactBatch: vi.fn() as unknown as IMaskraPipeline['redactBatch'],
      dispose: vi.fn().mockResolvedValue(undefined),
    };
    const server = await startMaskraHttpServer({
      host: '127.0.0.1',
      port: 0,
      pipeline: mockPipeline,
      vault,
    });
    handles.push(server);

    const handler = createMcpMessageHandler({ sidecarUrl: server.url });
    const initRes = await handler({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    expect((initRes?.result as { protocolVersion: string }).protocolVersion).toBe('2024-11-05');

    const notifyRes = await handler({ jsonrpc: '2.0', method: 'notifications/initialized' });
    expect(notifyRes).toBeNull();

    const listRes = await handler({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect((listRes?.result as { tools: unknown[] }).tools).toHaveLength(3);

    const callRedact = await handler({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'maskra_redact_text',
        arguments: { text: 'ID Card: 310101198108120313' },
      },
    });
    const redactPayload = JSON.parse(
      (callRedact?.result as { content: Array<{ text: string }> }).content[0]!.text
    ) as { sessionId: string; maskedText: string };
    expect(redactPayload.maskedText).toBe('ID Card: [ID_CARD_1]');

    const callRestore = await handler({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: {
        name: 'maskra_restore_text',
        arguments: {
          sessionId: redactPayload.sessionId,
          maskedText: `Verified ${redactPayload.maskedText}`,
        },
      },
    });
    const restorePayload = JSON.parse(
      (callRestore?.result as { content: Array<{ text: string }> }).content[0]!.text
    ) as { restoredText: string };
    expect(restorePayload.restoredText).toBe('Verified ID Card: 310101198108120313');
  });

  it('verifies oss-publish.yml OIDC provenance config and clean npm pack tarballs across all 3 MIT packages', async () => {
    const workflow = await fs.readFile(
      path.join(rootDir, '.github/workflows/oss-publish.yml'),
      'utf-8'
    );
    expect(workflow).toContain('id-token: write');
    expect(workflow).toContain("NODE_AUTH_TOKEN: ''");
    expect(workflow).toContain('--provenance --access public');
    expect(workflow).toContain('Dockerfile.sidecar');
    expect(workflow).toContain('ghcr.io/tumio-ltd/maskra-sidecar');
    expect(workflow).toContain("github.repository == 'tumio-ltd/maskra' && inputs.dry_run != true");
    // Tag-prefix split guards prevent publishing all 3 packages on a single tag push
    expect(workflow).toContain('n8n-v*)');
    expect(workflow).toContain('mcp-v*)');
    expect(workflow).toContain('PUBLISH_ROOT');
    expect(workflow).toContain('PUBLISH_N8N');
    expect(workflow).toContain('PUBLISH_MCP');
    expect(workflow).toContain('PUBLISH_MCP_REGISTRY');
    expect(workflow).toContain('mcp-registry-only');
    expect(workflow).toContain('mcp-publisher login github-oidc');
    expect(workflow).toContain("startsWith(github.ref, 'refs/tags/v')");

    // Run real `npm pack --dry-run --json` on root + both ecosystem packages
    for (const pkgRel of ['.', './packages/n8n-nodes-maskra', './packages/mcp-server']) {
      const stdout = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts', pkgRel], {
        cwd: rootDir,
        encoding: 'utf-8',
      });
      const parsed = JSON.parse(stdout) as Array<{
        name: string;
        size: number;
        files: Array<{ path: string }>;
      }>;
      expect(parsed).toHaveLength(1);
      const filePaths = parsed[0]!.files.map((f) => f.path);

      expect(filePaths.some((p) => p === 'LICENSE' || p.endsWith('/LICENSE'))).toBe(true);
      expect(filePaths.some((p) => p === 'README.md' || p.endsWith('/README.md'))).toBe(true);
      expect(filePaths.some((p) => p.includes('apps/desktop'))).toBe(false);
      expect(filePaths.some((p) => p.startsWith('design/'))).toBe(false);
      expect(filePaths.some((p) => p.endsWith('.lic'))).toBe(false);
      expect(filePaths.some((p) => path.basename(p) === '.DS_Store')).toBe(false);

      if (pkgRel === '.') {
        // Must never bundle bulky compiled standalone binaries into npm tarball
        expect(filePaths.some((p) => p.startsWith('dist/bin/'))).toBe(false);
        expect(parsed[0]!.size).toBeLessThan(5 * 1024 * 1024);
        expect(filePaths).toContain('PRIVACY.md');
        expect(filePaths).toContain('SECURITY.md');
      } else if (pkgRel.includes('mcp-server')) {
        expect(filePaths).toContain('PRIVACY.md');
        expect(filePaths).toContain('server.json');
      }
    }
  }, 20000);

  it('validates all 5 English n8n workflows and MCP Registry / Cursor plugin manifests', async () => {
    const expectedWorkflows = [
      '01_redact_binary_image.json',
      '02_vault_redact_llm_restore.json',
      '03_batch_webhook_audit.json',
      '04_fault_tolerant_continue_on_fail.json',
      '05_id_policy_ocr_sidecar.json',
    ];
    const workflowsDir = path.join(rootDir, 'packages/n8n-nodes-maskra/workflows');
    const actualFiles = (await fs.readdir(workflowsDir)).sort();
    expect(actualFiles).toEqual(expectedWorkflows);

    const n8nNode = new N8nMaskraNode();
    const opProp = n8nNode.description.properties.find((p) => p.name === 'operation');
    const validOps = new Set(
      (opProp?.options as Array<{ value: string }> | undefined)?.map((o) => o.value) ?? []
    );
    const validProfiles = new Set([
      'insurance_policy',
      'commercial_contract',
      'vat_invoice',
      'hr_resume',
      'chat_screenshot',
      'general',
    ]);
    const validStrategies = new Set(['black_box', 'pixelate', 'blur']);

    for (const file of expectedWorkflows) {
      const raw = await fs.readFile(path.join(workflowsDir, file), 'utf-8');
      expect(raw).not.toMatch(/[\u4e00-\u9fff]/);
      const wf = JSON.parse(raw) as {
        name: string;
        nodes: Array<{
          id: string;
          name: string;
          type: string;
          typeVersion: number;
          parameters: Record<string, unknown>;
        }>;
        connections: Record<string, unknown>;
        active: boolean;
      };
      expect(wf.name.length).toBeGreaterThan(5);
      expect(Array.isArray(wf.nodes)).toBe(true);
      expect(wf.nodes.length).toBeGreaterThanOrEqual(3);
      expect(Object.keys(wf.connections).length).toBeGreaterThanOrEqual(2);
      expect(wf.active).toBe(false);

      const maskraNodes = wf.nodes.filter((n) => n.type === 'n8n-nodes-maskra.maskra');
      expect(maskraNodes.length).toBeGreaterThanOrEqual(1);
      for (const node of maskraNodes) {
        expect(node.typeVersion).toBe(1);
        expect(validOps.has(String(node.parameters.operation))).toBe(true);
        if (node.parameters.profile !== undefined) {
          expect(validProfiles.has(String(node.parameters.profile))).toBe(true);
        }
        if (node.parameters.strategy !== undefined) {
          expect(validStrategies.has(String(node.parameters.strategy))).toBe(true);
        }
      }
    }

    const serverJsonRaw = await fs.readFile(
      path.join(rootDir, 'packages/mcp-server/server.json'),
      'utf-8'
    );
    const serverJson = JSON.parse(serverJsonRaw) as {
      name: string;
      version: string;
      packages: Array<{
        registryType: string;
        identifier: string;
        version: string;
        transport: { type: string };
      }>;
    };
    const rootPkg = JSON.parse(
      await fs.readFile(path.join(rootDir, 'package.json'), 'utf-8')
    ) as { version: string; publishConfig: { access: string; provenance: boolean } };
    const n8nPkg = JSON.parse(
      await fs.readFile(path.join(rootDir, 'packages/n8n-nodes-maskra/package.json'), 'utf-8')
    ) as { version: string; publishConfig: { access: string; provenance: boolean } };
    const mcpPkg = JSON.parse(
      await fs.readFile(path.join(rootDir, 'packages/mcp-server/package.json'), 'utf-8')
    ) as { version: string; mcpName?: string; publishConfig: { access: string; provenance: boolean } };

    // Reserve OIDC provenance settings across all 3 MIT packages
    for (const pkg of [rootPkg, n8nPkg, mcpPkg]) {
      expect(pkg.publishConfig).toEqual({ access: 'public', provenance: true });
    }
    expect(serverJson.name).toBe('io.github.tumio-ltd/maskra');
    expect(mcpPkg.mcpName).toBe(serverJson.name);
    expect(serverJson.version).toBe(mcpPkg.version);
    expect(serverJson.packages[0]?.registryType).toBe('npm');
    expect(serverJson.packages[0]?.identifier).toBe('@maskra/mcp-server');
    expect(serverJson.packages[0]?.version).toBe(mcpPkg.version);
    expect(serverJson.packages[0]?.transport.type).toBe('stdio');
    expect(rootPkg.version).toBe('0.1.2');

    const pluginJson = JSON.parse(
      await fs.readFile(path.join(rootDir, '.cursor-plugin/plugin.json'), 'utf-8')
    ) as { name: string; license: string; mcpServers: string };
    expect(pluginJson.name).toBe('maskra');
    expect(pluginJson.license).toBe('MIT');
    expect(pluginJson.mcpServers).toBe('./mcp.json');

    const cursorMcp = JSON.parse(
      await fs.readFile(path.join(rootDir, '.cursor-plugin/mcp.json'), 'utf-8')
    ) as { mcpServers: { maskra: { command: string; args: string[] } } };
    expect(cursorMcp.mcpServers.maskra.command).toBe('npx');
    expect(cursorMcp.mcpServers.maskra.args).toContain('@maskra/mcp-server');
  });
});
