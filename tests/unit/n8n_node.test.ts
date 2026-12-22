/**
 * Unit Test Suite for WP-120 + Stage P0 DEMO-P4-1:
 * Zero-Dependency MIT n8n HTTP Sidecar Node Deep Integration (TC-604, TC-608, TC-609)
 * @module tests/unit/n8n_node.test
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { IExecuteFunctions, INodeExecutionData, INode } from 'n8n-workflow';
import { NodeOperationError } from 'n8n-workflow';
import { Maskra } from '../../packages/n8n-nodes-maskra/nodes/Maskra/Maskra.node.js';

function createParamLookup(overrides: Record<string, unknown>) {
  return (paramName: string, _itemIndex?: number, fallback?: unknown) => {
    if (paramName in overrides) return overrides[paramName];
    return fallback;
  };
}

describe('WP-120 / Stage P0: MIT n8n HTTP Sidecar Node Integration (TC-604, TC-608, TC-609)', () => {
  let maskraNode: Maskra;

  beforeEach(() => {
    maskraNode = new Maskra();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('WP-120.1: should scaffold MIT HTTP sidecar n8n node with English properties and SVG icon', () => {
    const desc = maskraNode.description;
    expect(desc.name).toBe('maskra');
    expect(desc.displayName).toBe('Maskra Privacy Redaction');
    expect(desc.icon).toBe('file:maskra.svg');
    expect(desc.group).toContain('transform');
    expect(desc.inputs).toEqual(['main']);
    expect(desc.outputs).toEqual(['main']);

    const propNames = desc.properties.map((p) => p.name);
    expect(propNames).toContain('operation');
    expect(propNames).toContain('sidecarUrl');
    expect(propNames).toContain('bearerToken');
    expect(propNames).toContain('binaryPropertyName');
    expect(propNames).toContain('strategy');
    expect(propNames).toContain('profile');
    expect(propNames).toContain('corporateExemptionLevel');
    expect(propNames).toContain('whitelist');
    expect(propNames).toContain('paddingRatio');
    expect(propNames).toContain('attachAudit');

    const svgPath = path.resolve(
      __dirname,
      '../../packages/n8n-nodes-maskra/nodes/Maskra/maskra.svg'
    );
    expect(fs.existsSync(svgPath)).toBe(true);
    expect(fs.readFileSync(svgPath, 'utf-8')).toContain('<svg');
  });

  it('WP-120.2 & TC-604: should execute dual-track image redaction over loopback HTTP Sidecar and attach SHA256 audit fingerprint', async () => {
    const dummyImageBuffer = Buffer.from('fake_image_bytes');
    const redactedBuffer = Buffer.from('redacted_image_bytes');
    const auditRecord = {
      documentHash: 'a'.repeat(64),
      redactedHash: 'b'.repeat(64),
      timestamp: new Date().toISOString(),
      entitiesCount: 1,
    };

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          redactedImageBase64: redactedBuffer.toString('base64'),
          auditRecord,
          masksAppliedCount: 1,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const mockItems: INodeExecutionData[] = [
      {
        json: { invoiceId: 'INV-2026-001' },
        binary: {
          data: {
            data: 'base64str',
            mimeType: 'image/png',
            fileName: 'doc_01.png',
          },
        },
      },
    ];

    const mockContext = {
      getInputData: () => mockItems,
      getNodeParameter: createParamLookup({
        operation: 'redactImage',
        sidecarUrl: 'http://127.0.0.1:8787/',
        bearerToken: 'secret-token-123',
        binaryPropertyName: 'data',
        strategy: 'black_box',
        profile: 'insurance_policy',
        corporateExemptionLevel: 'balanced',
        whitelist: 'PingAn Insurance',
        paddingRatio: 0.04,
        attachAudit: true,
      }),
      helpers: {
        getBinaryDataBuffer: vi.fn().mockResolvedValue(dummyImageBuffer),
        prepareBinaryData: vi.fn().mockImplementation(async (buf, fileName, mimeType) => ({
          data: buf.toString('base64'),
          fileName,
          mimeType,
        })),
      },
      continueOnFail: () => false,
      getNode: () => ({}) as INode,
    } as unknown as IExecuteFunctions;

    const result = await maskraNode.execute.call(mockContext);

    expect(result).toHaveLength(1);
    expect(result[0]).toHaveLength(1);

    const outItem = result[0]![0]!;
    expect(outItem.json.invoiceId).toBe('INV-2026-001');
    expect(outItem.json.maskraAudit).toMatchObject({
      documentHash: 'a'.repeat(64),
      entitiesCount: 1,
    });
    expect(outItem.binary?.data?.fileName).toBe('doc_01.png');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toBe('http://127.0.0.1:8787/v1/redact');
    expect((calledInit.headers as Record<string, string>).Authorization).toBe(
      'Bearer secret-token-123'
    );
    expect(JSON.parse(String(calledInit.body))).toMatchObject({
      strategy: 'black_box',
      profile: 'insurance_policy',
      whitelist: ['PingAn Insurance'],
      paddingRatio: 0.04,
      attachAudit: true,
    });
  });

  it('WP-120.3 & TC-608: should scrub error messages and support continueOnFail without leaking PII', async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValue(
        new Error(
          'Sidecar failed on ID 110101199003072345, phone 13812345678, email alice@example.com'
        )
      );
    vi.stubGlobal('fetch', fetchMock);

    const mockItems: INodeExecutionData[] = [
      {
        json: { id: 101 },
        binary: {
          data: { data: 'b64', mimeType: 'image/png', fileName: 'sample.png' },
        },
      },
    ];

    const getParam = createParamLookup({
      operation: 'redactImage',
      sidecarUrl: 'http://127.0.0.1:8787',
      binaryPropertyName: 'data',
    });

    const mockContextStrict = {
      getInputData: () => mockItems,
      getNodeParameter: getParam,
      helpers: {
        getBinaryDataBuffer: vi.fn().mockResolvedValue(Buffer.from('test')),
        prepareBinaryData: vi.fn(),
      },
      continueOnFail: () => false,
      getNode: () => ({}) as INode,
    } as unknown as IExecuteFunctions;

    await expect(maskraNode.execute.call(mockContextStrict)).rejects.toThrow(NodeOperationError);

    try {
      await maskraNode.execute.call(mockContextStrict);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      expect(msg).not.toContain('110101199003072345');
      expect(msg).not.toContain('13812345678');
      expect(msg).not.toContain('alice@example.com');
      expect(msg).toContain('******************');
      expect(msg).toContain('***********');
      expect(msg).toContain('***@***.***');
    }

    const mockContextContinue = {
      getInputData: () => mockItems,
      getNodeParameter: getParam,
      helpers: {
        getBinaryDataBuffer: vi.fn().mockResolvedValue(Buffer.from('test')),
        prepareBinaryData: vi.fn(),
      },
      continueOnFail: () => true,
      getNode: () => ({}) as INode,
    } as unknown as IExecuteFunctions;

    const result = await maskraNode.execute.call(mockContextContinue);
    expect(result[0]).toHaveLength(1);
    const item = result[0]![0]!;
    expect(item.json.id).toBe(101);
    expect(String(item.json.error)).toContain('***@***.***');
    expect(String(item.json.error)).not.toContain('110101199003072345');
  });

  it('WP-120.4 & MIT Zero-Dep Boundary: should support Semantic Vault text redact & restore over HTTP Sidecar with zero native deps', async () => {
    const pkgPath = path.resolve(__dirname, '../../packages/n8n-nodes-maskra/package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as {
      license: string;
      dependencies: Record<string, string>;
    };
    expect(pkg.license).toBe('MIT');
    expect(pkg.dependencies).toEqual({});

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            sessionId: 'sess-mit-01',
            maskedText: 'Contact [PERSON_1] at [PHONE_1]',
            entityCount: 2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            ok: true,
            restoredText: 'Approved for Zhang San (13800138000)',
            replacedCount: 2,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
    vi.stubGlobal('fetch', fetchMock);

    const redactCtx = {
      getInputData: () => [{ json: {} }],
      getNodeParameter: createParamLookup({
        operation: 'vaultRedactText',
        sidecarUrl: 'http://127.0.0.1:8787',
        inputText: 'Contact Zhang San at 13800138000',
        sessionId: 'sess-mit-01',
      }),
      helpers: { getBinaryDataBuffer: vi.fn(), prepareBinaryData: vi.fn() },
      continueOnFail: () => false,
      getNode: () => ({}) as INode,
    } as unknown as IExecuteFunctions;

    const redacted = await maskraNode.execute.call(redactCtx);
    expect(redacted[0]![0]!.json.maskedText).toBe('Contact [PERSON_1] at [PHONE_1]');

    const restoreCtx = {
      getInputData: () => [{ json: {} }],
      getNodeParameter: createParamLookup({
        operation: 'vaultRestoreText',
        sidecarUrl: 'http://127.0.0.1:8787',
        sessionId: 'sess-mit-01',
        maskedText: 'Approved for [PERSON_1] ([PHONE_1])',
      }),
      helpers: { getBinaryDataBuffer: vi.fn(), prepareBinaryData: vi.fn() },
      continueOnFail: () => false,
      getNode: () => ({}) as INode,
    } as unknown as IExecuteFunctions;

    const restored = await maskraNode.execute.call(restoreCtx);
    expect(restored[0]![0]!.json.restoredText).toBe('Approved for Zhang San (13800138000)');
  });

  it('WP-120.5 & TC-609: should process a batch workflow of 50 documents without failure', async () => {
    const batchSize = 50;
    const dummyImageBuffer = Buffer.from('batch_image_data');

    const fetchMock = vi.fn().mockImplementation(async () =>
      new Response(
        JSON.stringify({
          ok: true,
          redactedImageBase64: Buffer.from('redacted_data').toString('base64'),
          auditRecord: {
            documentHash: 'c'.repeat(64),
            timestamp: new Date().toISOString(),
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    const items: INodeExecutionData[] = Array.from({ length: batchSize }, (_, i) => ({
      json: { index: i, docId: `DOC-${i}` },
      binary: {
        data: {
          data: 'dummy_base64',
          fileName: `doc_${i}.png`,
          mimeType: 'image/png',
        },
      },
    }));

    const mockContext = {
      getInputData: () => items,
      getNodeParameter: createParamLookup({
        operation: 'redactImage',
        sidecarUrl: 'http://127.0.0.1:8787',
        binaryPropertyName: 'data',
        strategy: 'pixelate',
        attachAudit: true,
      }),
      helpers: {
        getBinaryDataBuffer: vi.fn().mockResolvedValue(dummyImageBuffer),
        prepareBinaryData: vi.fn().mockImplementation(async (buf, fileName, mimeType) => ({
          data: buf.toString('base64'),
          fileName,
          mimeType,
        })),
      },
      continueOnFail: () => false,
      getNode: () => ({}) as INode,
    } as unknown as IExecuteFunctions;

    const result = await maskraNode.execute.call(mockContext);

    expect(result[0]).toHaveLength(batchSize);
    expect(fetchMock).toHaveBeenCalledTimes(batchSize);

    for (let i = 0; i < batchSize; i++) {
      const item = result[0]![i]!;
      expect(item.json.docId).toBe(`DOC-${i}`);
      expect(item.json.maskraAudit).toBeDefined();
      expect(item.binary?.data?.fileName).toBe(`doc_${i}.png`);
    }
  });
});
