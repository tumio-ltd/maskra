/**
 * Document Profile Configuration Contract (07 Specification / WP-108)
 * Decouples domain-specific redaction strategies, entity subsets, and whitelists.
 * @module maskra/core/profile/profile.interface
 */

import type { PiiEntityType } from '../types/pii.js';

export interface DocumentProfile {
  /** Profile identifier (e.g. 'insurance_policy', 'commercial_contract') */
  profileId: string;
  /** Human-readable display name */
  name: string;
  /** Purpose description */
  description?: string;
  /** Active PII entity types for this document category */
  activeEntities: PiiEntityType[];
  /** Whitelist file paths or terms */
  domainWhitelist?: string[];
  /** Whether to enable corporate SRL disambiguation */
  enableCorporateSRL?: boolean;
  /** Corporate exemption strictness level */
  corporateExemptionLevel?: 'strict' | 'balanced' | 'permissive';
  /** Whether to redact vehicle identification (plate number, VIN, engine number) */
  maskVehicleId?: boolean;
  /** Default coordinate padding ratio */
  paddingRatio?: number;
}
