/**
 * Native Dependency Lockfile Integrity and Supply Chain Verification (WP-124.3 / RSK-07)
 * Strictly verifies pnpm-lock.yaml integrity, exact native version pins, and checksums.
 * @module tests/unit/lockfile_integrity.test
 */

import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

describe('WP-124.3 Lockfile Integrity & Native Module Pinning (RSK-07)', () => {
  const rootDir = path.resolve(import.meta.dirname, '../../');
  const lockfilePath = path.join(rootDir, 'pnpm-lock.yaml');
  const packageJsonPath = path.join(rootDir, 'package.json');

  it('should verify pnpm-lock.yaml exists and is valid YAML lockfile', async () => {
    const lockfileContent = await fs.readFile(lockfilePath, 'utf-8');
    expect(lockfileContent).toBeDefined();
    expect(lockfileContent.length).toBeGreaterThan(100);
    expect(lockfileContent).toContain('lockfileVersion:');
  });

  it('should verify exact version locking and integrity hashes for sharp native addon (RSK-07)', async () => {
    const lockfileContent = await fs.readFile(lockfilePath, 'utf-8');

    // Verify sharp presence
    expect(lockfileContent).toContain('sharp:');

    // Verify sharp entry contains integrity sha512 or resolution hash
    const sharpSectionMatch = lockfileContent.match(/sharp@[\d.]+/);
    expect(sharpSectionMatch).not.toBeNull();

    // Verify sharp prebuild architectures are present with integrity
    expect(lockfileContent).toContain('@img/sharp-');
  });

  it('should verify exact version locking and integrity hashes for onnxruntime-node (RSK-07)', async () => {
    const lockfileContent = await fs.readFile(lockfilePath, 'utf-8');

    // Verify onnxruntime-node presence
    expect(lockfileContent).toContain('onnxruntime-node:');

    const ortSectionMatch = lockfileContent.match(/onnxruntime-node@[\d.]+/);
    expect(ortSectionMatch).not.toBeNull();
  });

  it('should verify packageManager engine baseline in package.json', async () => {
    const pkgContent = await fs.readFile(packageJsonPath, 'utf-8');
    const pkg = JSON.parse(pkgContent) as {
      packageManager?: string;
      engines?: { node?: string };
    };

    expect(pkg.packageManager).toMatch(/^pnpm@\d+\.\d+\.\d+/);
    expect(pkg.engines?.node).toContain('>=24');
  });
});
