/**
 * Pure Offline Ed25519 `.lic` Cryptographic Verifier & Entitlement Policy (Stage P0 / DEC-14)
 * Guarantees 100% offline verification with zero network calls and JetBrains/Yaak-style perpetual fallback.
 * @module maskra/core/licensing/offline-license
 */

import crypto from 'node:crypto';

export type LicenseTier = 'community' | 'pro' | 'team' | 'enterprise';

export interface MaskraLicensePayload {
  schemaVersion: 1;
  licenseId: string;
  tier: LicenseTier;
  holderName: string;
  issuedAt: string;
  expiresAt?: string | null;
  updateUntil?: string | null;
  maxSeats: number;
  machineFingerprint?: string;
  features: string[];
}

export interface LicenseEntitlements {
  tier: LicenseTier;
  maxPdfPagesPerDoc: number;
  batchMaxConcurrentDocs: number;
  vaultEnabled: boolean;
  pdfAuditExportEnabled: boolean;
  customProfilesEnabled: boolean;
  perpetualFallbackActive: boolean;
}

export type LicenseErrorCode =
  | 'ERR_LICENSE_FORMAT'
  | 'ERR_LICENSE_SIGNATURE_INVALID'
  | 'ERR_LICENSE_MACHINE_MISMATCH'
  | 'ERR_LICENSE_EXPIRED'
  | 'ERR_LICENSE_UPDATE_WINDOW_EXPIRED';

export interface LicenseVerificationResult {
  valid: boolean;
  payload?: MaskraLicensePayload;
  errorCode?: LicenseErrorCode;
  errorMessage?: string;
  entitlements: LicenseEntitlements;
}

export interface VerifyLicenseOptions {
  publicKeyPem: string;
  machineFingerprint?: string;
  appBuildDate?: string | Date;
  now?: string | Date;
}

export const LICENSE_TOKEN_PREFIX = 'MASKRA-LIC-V1';

const VALID_TIERS = new Set<LicenseTier>(['community', 'pro', 'team', 'enterprise']);

/** Recursively sorts object keys so canonical JSON bytes match identically across signer & verifier. */
export function canonicalizeJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalizeJson(item)).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const body = entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJson(v)}`).join(',');
  return `{${body}}`;
}

/** Generates a fresh Ed25519 keypair in PEM format for test suites or offline license issuers. */
export function generateEd25519KeyPair(): { publicKeyPem: string; privateKeyPem: string } {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  return {
    publicKeyPem: publicKey.export({ format: 'pem', type: 'spki' }).toString(),
    privateKeyPem: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
  };
}

/** Signs a `MaskraLicensePayload` into an offline `MASKRA-LIC-V1.<payload>.<sig>` token. */
export function signLicensePayload(payload: MaskraLicensePayload, privateKeyPem: string): string {
  const canonical = canonicalizeJson(payload);
  const encodedPayload = Buffer.from(canonical, 'utf8').toString('base64url');
  const signature = crypto.sign(null, Buffer.from(encodedPayload, 'utf8'), privateKeyPem);
  return `${LICENSE_TOKEN_PREFIX}.${encodedPayload}.${signature.toString('base64url')}`;
}

/** Resolves runtime capability limits from a verified or fallback license tier. */
export function resolveLicenseEntitlements(
  verification?: Pick<LicenseVerificationResult, 'valid' | 'payload'> | null
): LicenseEntitlements {
  const activeTier: LicenseTier =
    verification?.valid && verification.payload ? verification.payload.tier : 'community';

  const perpetualFallbackActive = Boolean(
    verification?.valid &&
      verification.payload?.updateUntil &&
      !verification.payload.expiresAt
  );

  switch (activeTier) {
    case 'enterprise':
    case 'team':
      return {
        tier: activeTier,
        maxPdfPagesPerDoc: 100,
        batchMaxConcurrentDocs: 16,
        vaultEnabled: true,
        pdfAuditExportEnabled: true,
        customProfilesEnabled: true,
        perpetualFallbackActive,
      };

    case 'pro':
      return {
        tier: 'pro',
        maxPdfPagesPerDoc: 100,
        batchMaxConcurrentDocs: 8,
        vaultEnabled: true,
        pdfAuditExportEnabled: false,
        customProfilesEnabled: true,
        perpetualFallbackActive,
      };

    case 'community':
    default:
      return {
        tier: 'community',
        maxPdfPagesPerDoc: 3,
        batchMaxConcurrentDocs: 1,
        vaultEnabled: true,
        pdfAuditExportEnabled: false,
        customProfilesEnabled: false,
        perpetualFallbackActive: false,
      };
  }
}

export function checkEntitlement(
  entitlements: LicenseEntitlements,
  feature: 'pdf_unlimited' | 'pdf_audit_export' | 'custom_profiles' | 'vault_reversible'
): boolean {
  switch (feature) {
    case 'pdf_unlimited':
      return entitlements.maxPdfPagesPerDoc > 3;
    case 'pdf_audit_export':
      return entitlements.pdfAuditExportEnabled;
    case 'custom_profiles':
      return entitlements.customProfilesEnabled;
    case 'vault_reversible':
      return entitlements.vaultEnabled;
  }
}

function failResult(
  errorCode: LicenseErrorCode,
  errorMessage: string
): LicenseVerificationResult {
  return {
    valid: false,
    errorCode,
    errorMessage,
    entitlements: resolveLicenseEntitlements(null),
  };
}

/**
 * Verifies a `MASKRA-LIC-V1` token strictly offline using Ed25519 asymmetric verification,
 * hardware fingerprint binding (if present), subscription expiry, and perpetual fallback cutoff.
 */
export function verifyLicenseToken(
  token: string,
  options: VerifyLicenseOptions
): LicenseVerificationResult {
  const trimmed = token.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 3 || parts[0] !== LICENSE_TOKEN_PREFIX || !parts[1] || !parts[2]) {
    return failResult('ERR_LICENSE_FORMAT', 'Invalid MASKRA-LIC-V1 envelope structure');
  }

  const encodedPayload = parts[1];
  const encodedSig = parts[2];

  let sigValid = false;
  try {
    const signatureBuf = Buffer.from(encodedSig, 'base64url');
    sigValid = crypto.verify(
      null,
      Buffer.from(encodedPayload, 'utf8'),
      options.publicKeyPem,
      signatureBuf
    );
  } catch {
    return failResult('ERR_LICENSE_SIGNATURE_INVALID', 'Failed to verify Ed25519 signature');
  }

  if (!sigValid) {
    return failResult('ERR_LICENSE_SIGNATURE_INVALID', 'Ed25519 license signature mismatch');
  }

  let payload: MaskraLicensePayload;
  try {
    const jsonText = Buffer.from(encodedPayload, 'base64url').toString('utf8');
    payload = JSON.parse(jsonText) as MaskraLicensePayload;
  } catch {
    return failResult('ERR_LICENSE_FORMAT', 'Malformed base64url JSON license payload');
  }

  if (
    payload?.schemaVersion !== 1 ||
    typeof payload.licenseId !== 'string' ||
    !VALID_TIERS.has(payload.tier) ||
    typeof payload.holderName !== 'string' ||
    typeof payload.issuedAt !== 'string' ||
    typeof payload.maxSeats !== 'number' ||
    !Array.isArray(payload.features)
  ) {
    return failResult('ERR_LICENSE_FORMAT', 'License payload failed schema validation');
  }

  // Optional machine fingerprint binding
  if (payload.machineFingerprint) {
    if (!options.machineFingerprint || options.machineFingerprint !== payload.machineFingerprint) {
      return failResult(
        'ERR_LICENSE_MACHINE_MISMATCH',
        'License hardware fingerprint does not match this host'
      );
    }
  }

  // Check hard expiration date (for time-limited subscriptions / trials)
  const nowMs = options.now ? new Date(options.now).getTime() : Date.now();
  if (payload.expiresAt) {
    const expMs = new Date(payload.expiresAt).getTime();
    if (!Number.isFinite(expMs) || nowMs > expMs) {
      return failResult('ERR_LICENSE_EXPIRED', 'License subscription period has expired');
    }
  }

  // Check Perpetual Fallback cutoff (`updateUntil` vs `appBuildDate`)
  if (payload.updateUntil && options.appBuildDate) {
    const cutoffMs = new Date(payload.updateUntil).getTime();
    const buildMs = new Date(options.appBuildDate).getTime();
    if (Number.isFinite(cutoffMs) && Number.isFinite(buildMs) && buildMs > cutoffMs) {
      return failResult(
        'ERR_LICENSE_UPDATE_WINDOW_EXPIRED',
        `Build date exceeds perpetual fallback cutoff (${payload.updateUntil})`
      );
    }
  }

  return {
    valid: true,
    payload,
    entitlements: resolveLicenseEntitlements({ valid: true, payload }),
  };
}
