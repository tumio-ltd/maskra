/**
 * Maskra: Zero-Python native visual document redaction and PII masking engine
 * Complete TypeScript SDK core entry and public API exports (WP-118).
 * @module maskra
 */

export const MASKRA_VERSION = '0.1.0';

// 1. Core type definitions and contracts
export * from './core/types/index.js';

// 2. OCR engine abstractions and RapidOCR ONNX native pipelines
export * from './core/ocr/index.js';

// 3. Sharp pixel-level irreversible rendering engine
export * from './core/renderer/index.js';

// 4. Cascade PII detectors
export * from './core/pii/regex/index.js';
export * from './core/pii/anchors/index.js';
export * from './core/pii/gazetteers/index.js';
export * from './core/pii/whitelist/index.js';
export * from './core/pii/srl/index.js';
export * from './core/pii/ner/index.js';

// 5. Interpolation engines (CJK & Proportional Western)
export * from './core/interpolation/index.js';

// 6. Batch streaming and 512MB memory backpressure scheduler
export * from './core/batch/index.js';

// 7. Zero-plaintext security scrubber
export * from './core/security/index.js';

// 8. Cryptographic audit report generators
export * from './core/audit/index.js';

// 9. Unified Pipeline facade and shared singleton factory
export * from './core/pipeline/index.js';

// 10. In-memory reversible semantic placeholder vault (Stage P0)
export * from './core/vault/index.js';

// 11. Offline Ed25519 `.lic` verifier & entitlement resolver (Stage P0)
// MIT boundary note: contains zero embedded private keys, zero network calls, and zero commercial
// desktop/backend imports; callers must supply publicKeyPem for verification.
export * from './core/licensing/index.js';
