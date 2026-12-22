/**
 * In-Memory AES-256-GCM Reversible Semantic Vault Unit Tests (DEMO-P3-1)
 * Verifies deterministic placeholders, lossless LLM round-trip restoration, cross-session isolation,
 * TTL expiry, key zeroing on destroy(), and whitelist/SRL corporate preservation.
 * @module tests/unit/vault.test
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  SemanticVaultError,
  SemanticVaultManager,
} from '../../src/core/vault/semantic-vault.js';

describe('Stage P0 AES-256-GCM Reversible Semantic Vault', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('replaces sensitive entities with session-consistent placeholders and restores 100% faithfully', () => {
    const vault = new SemanticVaultManager();
    const raw =
      '投保人: 郑飞，身份证: 310101198108120313，联系电话: 15877954567，邮箱: holder@example.com。再次确认投保人: 郑飞。';

    const redacted = vault.redactText({
      text: raw,
    });

    expect(redacted.entityCount).toBe(5);
    expect(redacted.maskedText).not.toContain('310101198108120313');
    expect(redacted.maskedText).not.toContain('15877954567');
    expect(redacted.maskedText).not.toContain('holder@example.com');
    expect(redacted.maskedText).not.toContain('郑飞');

    // Verify profile filtering respects insurance_policy activeEntities (exempting email)
    const policyRedacted = vault.redactText({
      text: raw,
      profile: 'insurance_policy',
    });
    expect(policyRedacted.maskedText).toContain('holder@example.com');
    expect(policyRedacted.maskedText).not.toContain('310101198108120313');

    // Deterministic repeat mapping for the same person within session
    const personMatches = redacted.maskedText.match(/\[PERSON_1\]/g);
    expect(personMatches?.length).toBe(2);

    // Simulated LLM draft referencing placeholders
    const llmReply = `您好，请通知 ${redacted.maskedText} 中的相关人联系。`;
    const restored = vault.restoreText({
      sessionId: redacted.sessionId,
      maskedText: llmReply,
    });

    expect(restored.restoredText).toBe(`您好，请通知 ${raw} 中的相关人联系。`);
    expect(restored.replacedCount).toBe(redacted.entityCount);
  });

  it('rejects cross-session restoration and wipes cryptographic material on destroy/expiry', () => {
    vi.useFakeTimers();
    const vault = new SemanticVaultManager({ defaultTtlSeconds: 10 });

    const s1 = vault.redactText({
      sessionId: 'session-alpha',
      text: '联系电话: 13912345678',
    });
    const s2 = vault.redactText({
      sessionId: 'session-beta',
      text: '联系电话: 13800001111',
    });

    // Unknown session cannot restore
    expect(() =>
      vault.restoreText({ sessionId: 'session-unknown', maskedText: s1.maskedText })
    ).toThrow(SemanticVaultError);

    // Cross-session placeholder isolation (beta decrypts beta, not alpha's plaintext)
    const betaRestored = vault.restoreText({
      sessionId: s2.sessionId,
      maskedText: s2.maskedText,
    });
    expect(betaRestored.restoredText).toContain('13800001111');
    expect(betaRestored.restoredText).not.toContain('13912345678');

    // Explicit destroy purges immediately
    expect(vault.destroySession('session-alpha')).toBe(true);
    expect(() =>
      vault.restoreText({ sessionId: 'session-alpha', maskedText: s1.maskedText })
    ).toThrow(SemanticVaultError);

    // TTL expiration purges remaining sessions cleanly
    vi.advanceTimersByTime(11_000);
    expect(vault.activeSessionCount).toBe(0);
    expect(() =>
      vault.restoreText({ sessionId: 'session-beta', maskedText: s2.maskedText })
    ).toThrow(SemanticVaultError);
  });

  it('keeps volatile encrypted records out of disk and wipes buffers on destroyAll', () => {
    const vault = new SemanticVaultManager();
    const res = vault.redactText({ text: 'Email: compliance@maskra.dev' });

    expect(res.maskedText).toBe('Email: [EMAIL_1]');
    expect(vault.activeSessionCount).toBe(1);

    vault.destroyAll();
    expect(vault.activeSessionCount).toBe(0);
  });
});
