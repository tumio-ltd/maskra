/**
 * Zero-Dependency HTTP Sidecar Community Node for n8n (Stage P0 / MIT)
 * Complies with n8n Verified Community Node guidelines: zero runtime dependencies,
 * zero filesystem/environment variable access, and 100% English UI metadata.
 * @module n8n-nodes-maskra/nodes/Maskra
 */

import type {
  IDataObject,
  IExecuteFunctions,
  INodeExecutionData,
  INodeType,
  INodeTypeDescription,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

export type MaskStrategy = 'black_box' | 'pixelate' | 'blur';
export type CorporateExemptionLevel = 'strict' | 'balanced' | 'permissive';
export type MaskraOperation = 'redactImage' | 'vaultRedactText' | 'vaultRestoreText';

function scrubErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/\b([1-9]\d{5}(?:18|19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx])\b/g, '******************')
    .replace(/(?:\+?86)?(?:\s|-)?\b(1[3-9]\d{9})\b/g, '***********')
    .replace(/[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+/g, '***@***.***');
}

export class Maskra implements INodeType {
  description: INodeTypeDescription = {
    displayName: 'Maskra Privacy Redaction',
    name: 'maskra',
    icon: 'file:maskra.svg',
    group: ['transform'],
    version: 1,
    subtitle: '={{$parameter["operation"]}}',
    description:
      'Local HTTP sidecar connector for offline visual document redaction and reversible semantic PII vault',
    defaults: { name: 'Maskra Privacy Redaction' },
    inputs: [NodeConnectionTypes.Main],
    outputs: [NodeConnectionTypes.Main],
    usableAsTool: true,
    properties: [
      {
        displayName: 'Operation',
        name: 'operation',
        type: 'options',
        noDataExpression: true,
        options: [
          {
            name: 'Redact Image',
            value: 'redactImage',
            description: 'Apply irreversible pixel redaction to binary document images',
            action: 'Apply irreversible pixel redaction to binary document images',
          },
          {
            name: 'Vault Redact Text',
            value: 'vaultRedactText',
            description: 'Replace sensitive entities in text with session placeholders before LLM inference',
            action: 'Replace sensitive entities in text with session placeholders before LLM inference',
          },
          {
            name: 'Vault Restore Text',
            value: 'vaultRestoreText',
            description: 'Restore semantic placeholders back to original values via local AES-256-GCM vault',
            action: 'Restore semantic placeholders back to original values via local AES-256-GCM vault',
          },
        ],
        default: 'redactImage',
      },
      {
        displayName: 'Sidecar Base URL',
        name: 'sidecarUrl',
        type: 'string',
        default: 'http://127.0.0.1:8787',
        description: 'Base URL of your local or private Maskra HTTP sidecar daemon (`maskra serve`)',
      },
      {
        displayName: 'Bearer Token',
        name: 'bearerToken',
        type: 'string',
        typeOptions: { password: true },
        default: '',
        description: 'Optional Bearer authentication token configured on the Maskra sidecar',
      },
      {
        displayName: 'Binary Property',
        name: 'binaryPropertyName',
        type: 'string',
        default: 'data',
        displayOptions: { show: { operation: ['redactImage'] } },
        description: 'Name of the binary property containing the input image to redact',
      },
      {
        displayName: 'Masking Strategy',
        name: 'strategy',
        type: 'options',
        displayOptions: { show: { operation: ['redactImage'] } },
        options: [
          { name: 'Black Box (Solid Color Fill)', value: 'black_box' },
          { name: 'Pixelate (Irreversible Mosaic)', value: 'pixelate' },
          { name: 'Blur (Gaussian Convolution)', value: 'blur' },
        ],
        default: 'black_box',
        description: 'Visual masking algorithm applied to detected sensitive PII regions',
      },
      {
        displayName: 'Document Profile',
        name: 'profile',
        type: 'options',
        displayOptions: { show: { operation: ['redactImage', 'vaultRedactText'] } },
        options: [
          { name: 'Chat Screenshot', value: 'chat_screenshot' },
          { name: 'Commercial Contract', value: 'commercial_contract' },
          { name: 'General Document', value: 'general' },
          { name: 'HR Resume', value: 'hr_resume' },
          { name: 'Insurance Policy (Default)', value: 'insurance_policy' },
          { name: 'VAT Invoice', value: 'vat_invoice' },
        ],
        default: 'insurance_policy',
        description: 'Domain profile controlling anchor priorities and PII detection rules',
      },
      {
        displayName: 'Corporate Exemption Level',
        name: 'corporateExemptionLevel',
        type: 'options',
        displayOptions: { show: { operation: ['redactImage', 'vaultRedactText'] } },
        options: [
          {
            name: 'Balanced (Exempt Issuer & Public Organizations)',
            value: 'balanced',
          },
          {
            name: 'Strict (Redact All Corporate Entities)',
            value: 'strict',
          },
          {
            name: 'Permissive (Maximize Public Organization Exemption)',
            value: 'permissive',
          },
        ],
        default: 'balanced',
        description: 'Semantic role labeling exemption level for public corporate entities',
      },
      {
        displayName: 'Whitelist (Comma Separated)',
        name: 'whitelist',
        type: 'string',
        default: '',
        displayOptions: { show: { operation: ['redactImage'] } },
        description: 'Custom entity names or terms to exempt from redaction',
      },
      {
        displayName: 'Padding Ratio',
        name: 'paddingRatio',
        type: 'number',
        default: 0.04,
        displayOptions: { show: { operation: ['redactImage'] } },
        description: 'Safety margin padding ratio around entity bounding boxes (0.01 - 0.10)',
      },
      {
        displayName: 'Attach Audit Report',
        name: 'attachAudit',
        type: 'boolean',
        default: true,
        displayOptions: { show: { operation: ['redactImage'] } },
        description: 'Whether to attach cryptographic SHA256 audit fingerprint to output item JSON',
      },
      {
        displayName: 'Input Text',
        name: 'inputText',
        type: 'string',
        default: '={{ $json.text }}',
        displayOptions: { show: { operation: ['vaultRedactText'] } },
        description: 'Plain text content to protect with session-scoped semantic placeholders',
      },
      {
        displayName: 'Session ID',
        name: 'sessionId',
        type: 'string',
        default: '',
        displayOptions: { show: { operation: ['vaultRedactText', 'vaultRestoreText'] } },
        description: 'Vault session identifier linking redaction and restoration requests',
      },
      {
        displayName: 'Masked Text',
        name: 'maskedText',
        type: 'string',
        default: '={{ $json.maskedText }}',
        displayOptions: { show: { operation: ['vaultRestoreText'] } },
        description: 'LLM output containing semantic placeholders to restore locally',
      },
    ],
  };

  async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
    const items = this.getInputData();
    const returnData: INodeExecutionData[] = [];

    const operation =
      ((this.getNodeParameter('operation', 0, 'redactImage') as MaskraOperation) || 'redactImage');
    const rawBaseUrl =
      (this.getNodeParameter('sidecarUrl', 0, 'http://127.0.0.1:8787') as string) ||
      'http://127.0.0.1:8787';
    const baseUrl = rawBaseUrl.replace(/\/+$/, '');
    const bearerToken = ((this.getNodeParameter('bearerToken', 0, '') as string) || '').trim();

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (bearerToken) {
      headers.Authorization = `Bearer ${bearerToken}`;
    }

    for (let i = 0; i < items.length; i++) {
      const currentItem = items[i];
      if (!currentItem) continue;

      try {
        if (operation === 'redactImage') {
          const binaryProp = this.getNodeParameter('binaryPropertyName', i, 'data') as string;
          const strategy = this.getNodeParameter('strategy', i, 'black_box') as MaskStrategy;
          const profile = this.getNodeParameter('profile', i, 'insurance_policy') as string;
          const corporateExemptionLevel = this.getNodeParameter(
            'corporateExemptionLevel',
            i,
            'balanced'
          ) as CorporateExemptionLevel;
          const whitelistRaw = (this.getNodeParameter('whitelist', i, '') as string) || '';
          const paddingRatio = this.getNodeParameter('paddingRatio', i, 0.04) as number;
          const attachAudit = this.getNodeParameter('attachAudit', i, true) as boolean;

          const itemBinary = currentItem.binary;
          if (!itemBinary || !itemBinary[binaryProp]) {
            throw new NodeOperationError(
              this.getNode(),
              `No binary property "${binaryProp}" found on item index ${i}`,
              { itemIndex: i }
            );
          }

          const inputBuffer = await this.helpers.getBinaryDataBuffer(i, binaryProp);
          const whitelist = whitelistRaw
            .split(',')
            .map((w) => w.trim())
            .filter((w) => w.length > 0);

          const payload: IDataObject = {
            imageBase64: inputBuffer.toString('base64'),
            strategy,
            profile,
            corporateExemptionLevel,
            paddingRatio,
            attachAudit,
          };
          if (whitelist.length > 0) {
            payload.whitelist = whitelist;
          }

          const res = (await this.helpers.httpRequest({
            method: 'POST',
            url: `${baseUrl}/v1/redact`,
            headers,
            body: payload,
            json: true,
            returnFullResponse: true,
            ignoreHttpStatusErrors: true,
          })) as {
            statusCode: number;
            body?: {
              ok: boolean;
              redactedImageBase64?: string;
              auditRecord?: IDataObject;
              masksAppliedCount?: number;
              error?: { message?: string };
            };
          };

          const data = res.body;
          if (res.statusCode < 200 || res.statusCode >= 300 || !data?.ok || !data.redactedImageBase64) {
            throw new NodeOperationError(
              this.getNode(),
              data?.error?.message || `Sidecar HTTP error (${res.statusCode})`,
              { itemIndex: i }
            );
          }

          const redactedBuffer = Buffer.from(data.redactedImageBase64, 'base64');
          const sourceBinary = itemBinary[binaryProp]!;
          const newBinary = await this.helpers.prepareBinaryData(
            redactedBuffer,
            sourceBinary.fileName,
            sourceBinary.mimeType
          );

          const newItem: INodeExecutionData = {
            json: { ...currentItem.json },
            binary: {
              ...itemBinary,
              [binaryProp]: newBinary,
            },
            pairedItem: { item: i },
          };

          if (attachAudit && data.auditRecord) {
            newItem.json.maskraAudit = data.auditRecord;
          }

          returnData.push(newItem);
          continue;
        }

        if (operation === 'vaultRedactText') {
          const text = this.getNodeParameter('inputText', i, '') as string;
          const sessionIdRaw = ((this.getNodeParameter('sessionId', i, '') as string) || '').trim();
          const profile = this.getNodeParameter('profile', i, 'insurance_policy') as string;
          const corporateExemptionLevel = this.getNodeParameter(
            'corporateExemptionLevel',
            i,
            'balanced'
          ) as CorporateExemptionLevel;

          const payload: IDataObject = {
            text,
            profile,
            corporateExemptionLevel,
          };
          if (sessionIdRaw) {
            payload.sessionId = sessionIdRaw;
          }

          const res = (await this.helpers.httpRequest({
            method: 'POST',
            url: `${baseUrl}/v1/vault/redact`,
            headers,
            body: payload,
            json: true,
            returnFullResponse: true,
            ignoreHttpStatusErrors: true,
          })) as {
            statusCode: number;
            body?: {
              ok: boolean;
              sessionId?: string;
              maskedText?: string;
              entityCount?: number;
              placeholderSummary?: IDataObject[];
              error?: { message?: string };
            };
          };

          const data = res.body;
          if (res.statusCode < 200 || res.statusCode >= 300 || !data?.ok) {
            throw new NodeOperationError(
              this.getNode(),
              data?.error?.message || `Sidecar vault HTTP error (${res.statusCode})`,
              { itemIndex: i }
            );
          }

          returnData.push({
            json: {
              ...currentItem.json,
              sessionId: data.sessionId,
              maskedText: data.maskedText,
              entityCount: data.entityCount,
              placeholderSummary: data.placeholderSummary,
            },
            binary: currentItem.binary,
            pairedItem: { item: i },
          });
          continue;
        }

        // vaultRestoreText
        const sessionId = ((this.getNodeParameter('sessionId', i, '') as string) || '').trim();
        const maskedText = this.getNodeParameter('maskedText', i, '') as string;

        const res = (await this.helpers.httpRequest({
          method: 'POST',
          url: `${baseUrl}/v1/vault/restore`,
          headers,
          body: { sessionId, maskedText },
          json: true,
          returnFullResponse: true,
          ignoreHttpStatusErrors: true,
        })) as {
          statusCode: number;
          body?: {
            ok: boolean;
            restoredText?: string;
            replacedCount?: number;
            error?: { message?: string };
          };
        };

        const data = res.body;
        if (res.statusCode < 200 || res.statusCode >= 300 || !data?.ok) {
          throw new NodeOperationError(
            this.getNode(),
            data?.error?.message || `Sidecar vault restore error (${res.statusCode})`,
            { itemIndex: i }
          );
        }

        returnData.push({
          json: {
            ...currentItem.json,
            sessionId,
            restoredText: data.restoredText,
            replacedCount: data.replacedCount,
          },
          binary: currentItem.binary,
          pairedItem: { item: i },
        });
      } catch (error: unknown) {
        const safeMessage = scrubErrorMessage(error);

        if (this.continueOnFail()) {
          returnData.push({
            json: { ...currentItem.json, error: safeMessage },
            binary: currentItem.binary,
            pairedItem: { item: i },
          });
          continue;
        }

        throw new NodeOperationError(this.getNode(), safeMessage, { itemIndex: i });
      }
    }

    return [returnData];
  }
}
