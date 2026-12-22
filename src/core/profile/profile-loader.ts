/**
 * Profile Loader & Resolver (07 Specification / WP-108)
 * Dynamically resolves builtin profiles, external JSON profile files, or custom config objects.
 * @module maskra/core/profile/profile-loader
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { BUILTIN_PROFILES } from './builtin-profiles.js';
import type { DocumentProfile } from './profile.interface.js';

/**
 * Resolves a document profile from string name, file path, or configuration object
 * @param profileInput Profile identifier, JSON file path, or DocumentProfile object
 * @returns DocumentProfile instance or null if not resolved
 */
export function resolveProfile(
  profileInput?: string | Record<string, unknown>
): DocumentProfile | null {
  if (!profileInput) {
    return null;
  }

  // 1. If passed as an object
  if (typeof profileInput === 'object') {
    if (typeof profileInput['profileId'] === 'string' && Array.isArray(profileInput['activeEntities'])) {
      return profileInput as unknown as DocumentProfile;
    }
    return null;
  }

  // 2. If passed as a builtin profile ID
  const trimmed = profileInput.trim();
  if (BUILTIN_PROFILES[trimmed]) {
    return BUILTIN_PROFILES[trimmed]!;
  }

  // 3. If passed as a JSON file path
  try {
    const resolvedPath = path.resolve(process.cwd(), trimmed);
    if (fs.existsSync(resolvedPath)) {
      const content = fs.readFileSync(resolvedPath, 'utf-8');
      const parsed = JSON.parse(content) as unknown;
      if (
        parsed &&
        typeof parsed === 'object' &&
        typeof (parsed as Record<string, unknown>)['profileId'] === 'string'
      ) {
        return parsed as DocumentProfile;
      }
    }
  } catch {
    // Ignore and fallback
  }

  return null;
}
