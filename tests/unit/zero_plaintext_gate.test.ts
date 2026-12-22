/**
 * Gate 4 Zero-Plaintext & High-Entropy Security Tests (P1-3-2)
 * @module tests/unit/zero_plaintext_gate.test
 */

import { describe, it, expect } from 'vitest';
import {
  CANARY_SAMPLES,
  computeShannonEntropy,
  runZeroPlaintextGate,
  scanObjectForPlaintextLeaks,
} from '../../scripts/verify-zero-plaintext-gate.js';

describe('Gate 4 Zero-Plaintext & Entropy Audit (P1-3-2)', () => {
  it('passes zero-plaintext gate cleanly across audit JSON, Vault, HTTP Sidecar, and CLI log buffers', async () => {
    const report = await runZeroPlaintextGate();
    expect(report.findings).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.surfacesChecked).toBe(4);
  });

  it('whitelists valid SHA-256 digests and semantic placeholders without false positives', () => {
    const cleanAudit = {
      documentHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      maskedText: 'Policyholder [PERSON_1], ID [ID_CARD_1], phone [PHONE_1]',
      redactedImageBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk',
    };
    expect(scanObjectForPlaintextLeaks(cleanAudit, 'unit_clean')).toEqual([]);
  });

  it('catches raw canary, URL-encoded canary, and unmasked regex leaks immediately', () => {
    const encodedLeak = {
      error: { message: `bad request for ${encodeURIComponent(CANARY_SAMPLES.email)}` },
    };
    const f1 = scanObjectForPlaintextLeaks(encodedLeak, 'unit_encoded');
    expect(f1.length).toBeGreaterThan(0);

    const rawIdLeak = {
      nested: { trace: 'unscrubbed 11010519880715003X leak' },
    };
    const f2 = scanObjectForPlaintextLeaks(rawIdLeak, 'unit_raw_regex');
    expect(f2.length).toBeGreaterThan(0);
    expect(computeShannonEntropy('a1B2c3D4e5F6g7H8i9J0k1L2')).toBeGreaterThan(4.2);
  });
});
