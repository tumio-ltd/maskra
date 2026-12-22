/**
 * Desktop Tauri Sidecar NDJSON IPC Protocol Contracts (WP-123.3, RSK-11)
 * @module maskra/core/types/ipc
 */

export type IpcCommand = 'PING' | 'REDACT_FILE' | 'GET_HEALTH' | 'SHUTDOWN';

export interface IpcRequest {
  id: string;
  command: IpcCommand;
  payload: {
    filePath?: string;
    outputPath?: string;
    strategy?: 'black_box' | 'pixelate' | 'blur';
    profile?: string;
    corporateExemptionLevel?: 'strict' | 'balanced' | 'permissive';
    whitelist?: string[];
    paddingRatio?: number;
    attachAudit?: boolean;
    skipOutputWrite?: boolean;
  };
}

export interface IpcResponse {
  id: string;
  ok: boolean;
  data?: {
    redactedPath?: string;
    auditRecord?: unknown;
    masksAppliedCount?: number;
    durationMs?: number;
    memoryRssBytes?: number;
  };
  error?: {
    code: string;
    message: string;
  };
}
