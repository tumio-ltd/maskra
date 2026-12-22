/**
 * Gate 3 Extended HTTP Sidecar Daemon Memory & Leak Soak Tests (Stage P1 / P1-3-2)
 * Verifies 200 concurrent mixed Vault + Redact cycles keep RSS < 512MB with bounded drift
 * and zero surviving leaked Vault sessions or HTTP 5xx failures.
 * @module tests/stress/sidecar_daemon_soak.test
 */

import { describe, it, expect } from 'vitest';
import { runSidecarSoak } from '../../scripts/verify-sidecar-soak.js';

describe('Gate 3 Extended HTTP Sidecar Daemon Soak Stress Test (P1-3-2)', () => {
  it('completes 200 mixed concurrent Sidecar + Vault cycles with RSS < 512MB and zero session leaks', async () => {
    const report = await runSidecarSoak({ cycles: 200 });

    expect(report.cyclesCompleted).toBe(200);
    expect(report.http5xxCount).toBe(0);
    expect(report.activeSessionsAfterPrune).toBe(0);
    expect(report.peakRssMb).toBeLessThan(512);
    expect(report.steadyDriftMb).toBeLessThanOrEqual(32);
    expect(report.ok).toBe(true);
  }, 30000);
});
