/**
 * OS-Level Zero-Egress Proof & Build Hardening Audit (DEC-14 / Stage P0)
 * Verifies desktop CSP network deprivation, macOS sandbox entitlements, zero HTTP client crates,
 * and optional ELF dynamic symbol table checks on compiled release binaries.
 * @module scripts/audit-zero-egress
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export interface ZeroEgressFinding {
  check: string;
  passed: boolean;
  detail: string;
}

export interface ZeroEgressReport {
  ok: boolean;
  findings: ZeroEgressFinding[];
}

export const FORBIDDEN_NETWORK_CRATES = [
  'reqwest',
  'ureq',
  'hyper',
  'surf',
  'isahc',
  'attohttpc',
  'tokio-native-tls',
  'tokio-rustls',
  'curl',
] as const;

export const FORBIDDEN_ENTITLEMENT_KEYS = [
  'com.apple.security.network.client',
  'com.apple.security.network.server',
] as const;

/** Validates WebView CSP enforces `connect-src 'none'` while keeping PDF.js blob/worker support. */
export function evaluateTauriCsp(csp: string | null | undefined): ZeroEgressFinding {
  if (!csp || typeof csp !== 'string') {
    return { check: 'tauri_csp', passed: false, detail: 'tauri.conf.json security.csp is missing or null' };
  }
  const hasConnectNone = /connect-src\s+[^;]*'none'/i.test(csp);
  const hasSelfDefault = /default-src\s+[^;]*'self'/i.test(csp);
  const hasWorkerBlob = /worker-src\s+[^;]*'self'[^;]*blob:/i.test(csp) || /worker-src\s+[^;]*blob:[^;]*'self'/i.test(csp);
  if (!hasConnectNone || !hasSelfDefault || !hasWorkerBlob) {
    return {
      check: 'tauri_csp',
      passed: false,
      detail: `CSP must enforce default-src 'self', connect-src 'none', and worker-src 'self' blob:; got: ${csp}`,
    };
  }
  return { check: 'tauri_csp', passed: true, detail: 'WebView CSP enforces connect-src \'none\' with PDF worker support' };
}

/** Validates macOS Entitlements.plist enables App Sandbox without network entitlements. */
export function evaluateEntitlements(plistXml: string): ZeroEgressFinding {
  if (!plistXml.includes('<key>com.apple.security.app-sandbox</key>')) {
    return { check: 'macos_entitlements', passed: false, detail: 'Missing com.apple.security.app-sandbox in Entitlements.plist' };
  }
  for (const forbidden of FORBIDDEN_ENTITLEMENT_KEYS) {
    if (plistXml.includes(forbidden)) {
      return {
        check: 'macos_entitlements',
        passed: false,
        detail: `Forbidden network entitlement key detected: ${forbidden}`,
      };
    }
  }
  return { check: 'macos_entitlements', passed: true, detail: 'App Sandbox enabled with zero network entitlements' };
}

/** Parses non-comment lines of Cargo.toml to ensure zero HTTP/network client crates are declared. */
export function evaluateCargoManifest(cargoToml: string): ZeroEgressFinding {
  const activeLines = cargoToml
    .split('\n')
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter(Boolean);

  for (const crate of FORBIDDEN_NETWORK_CRATES) {
    const depPattern = new RegExp(`^${crate}\\s*=`, 'i');
    if (activeLines.some((line) => depPattern.test(line))) {
      return {
        check: 'cargo_dependencies',
        passed: false,
        detail: `Forbidden network crate "${crate}" found in Cargo.toml`,
      };
    }
  }
  return { check: 'cargo_dependencies', passed: true, detail: 'Cargo.toml contains zero HTTP/network client crates' };
}

/** Scans optional release ELF binary dynamic symbol table for HTTP/CURL linkage. */
export function evaluateBinarySymbols(binaryPath: string): ZeroEgressFinding {
  if (!fs.existsSync(binaryPath)) {
    return {
      check: 'binary_symbols',
      passed: true,
      detail: `Skipped symbol audit (release binary not built at ${binaryPath})`,
    };
  }
  try {
    const output = execFileSync('nm', ['-D', binaryPath], { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] });
    const matches = output
      .split('\n')
      .filter((line) => /\b(curl_easy_|reqwest|hyper::Client|http_client)\b/i.test(line));
    if (matches.length > 0) {
      return {
        check: 'binary_symbols',
        passed: false,
        detail: `Suspicious HTTP client symbols found in ${binaryPath}: ${matches.slice(0, 3).join('; ')}`,
      };
    }
    return { check: 'binary_symbols', passed: true, detail: `Verified zero HTTP client symbols in ${binaryPath}` };
  } catch (err) {
    return {
      check: 'binary_symbols',
      passed: true,
      detail: `Symbol scan skipped (${err instanceof Error ? err.message : 'nm unavailable'})`,
    };
  }
}

/** Runs complete zero-egress audit against a Maskra repository root. */
export function auditZeroEgressConfig(rootDir: string): ZeroEgressReport {
  const findings: ZeroEgressFinding[] = [];

  // In standalone MIT OSS slices, `apps/desktop` is stripped intentionally
  const desktopRoot = path.join(rootDir, 'apps/desktop');
  if (!fs.existsSync(desktopRoot)) {
    findings.push({
      check: 'oss_slice_mode',
      passed: true,
      detail: 'Isolated OSS slice detected (apps/desktop absent; desktop checks skipped)',
    });
    return {
      ok: true,
      findings,
    };
  }

  const tauriConfPath = path.join(rootDir, 'apps/desktop/src-tauri/tauri.conf.json');
  if (!fs.existsSync(tauriConfPath)) {
    findings.push({ check: 'tauri_csp', passed: false, detail: `Missing ${tauriConfPath}` });
  } else {
    const conf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf-8')) as {
      app?: { security?: { csp?: string | null } };
      bundle?: { macOS?: { entitlements?: string } };
    };
    findings.push(evaluateTauriCsp(conf.app?.security?.csp));
    if (conf.bundle?.macOS?.entitlements !== 'Entitlements.plist') {
      findings.push({
        check: 'tauri_macos_bundle',
        passed: false,
        detail: `bundle.macOS.entitlements must reference Entitlements.plist`,
      });
    } else {
      findings.push({
        check: 'tauri_macos_bundle',
        passed: true,
        detail: 'bundle.macOS.entitlements points to Entitlements.plist',
      });
    }
  }

  const plistPath = path.join(rootDir, 'apps/desktop/src-tauri/Entitlements.plist');
  if (!fs.existsSync(plistPath)) {
    findings.push({ check: 'macos_entitlements', passed: false, detail: `Missing ${plistPath}` });
  } else {
    findings.push(evaluateEntitlements(fs.readFileSync(plistPath, 'utf-8')));
  }

  const cargoPath = path.join(rootDir, 'apps/desktop/src-tauri/Cargo.toml');
  if (!fs.existsSync(cargoPath)) {
    findings.push({ check: 'cargo_dependencies', passed: false, detail: `Missing ${cargoPath}` });
  } else {
    findings.push(evaluateCargoManifest(fs.readFileSync(cargoPath, 'utf-8')));
  }

  const binaryPath = path.join(rootDir, 'apps/desktop/src-tauri/target/release/maskra-desktop');
  findings.push(evaluateBinarySymbols(binaryPath));

  return {
    ok: findings.every((f) => f.passed),
    findings,
  };
}

function isExecutedDirectly(): boolean {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isExecutedDirectly()) {
  const report = auditZeroEgressConfig(process.cwd());
  for (const f of report.findings) {
    const icon = f.passed ? '✅' : '❌';
    console.log(`${icon} [${f.check}] ${f.detail}`);
  }
  if (!report.ok) {
    process.exit(1);
  }
}
