/**
 * 3-Tier Model Resolution Bus & Offline Safe Fallback (RSK-08, DEC-01)
 * @module maskra/core/ocr/model_manager
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_DET_MODEL_NAME = 'ocr_det.onnx';
export const DEFAULT_REC_MODEL_NAME = 'ocr_rec.onnx';
export const DEFAULT_DICT_FILE_NAME = 'ppocr_keys_v1.txt';

export interface ModelResolutionResult {
  detPath: string | null;
  recPath: string | null;
  dictPath: string | null;
  isComplete: boolean;
  searchedDirs: string[];
}

/**
 * Returns candidate search directories in 3-tier precedence order:
 * 1. Explicit directory passed by caller or `process.env.MASKRA_MODEL_DIR`
 * 2. OS-standard user cache directory (~/.cache/maskra/models)
 * 3. Local bundled package directory (../models or configs/models)
 */
export function getCandidateModelDirs(explicitDir?: string): string[] {
  const dirs: string[] = [];

  // Priority 1: Explicit parameter
  if (explicitDir && explicitDir.trim().length > 0) {
    dirs.push(path.resolve(explicitDir.trim()));
  }

  // Priority 1 (env): MASKRA_MODEL_DIR
  const envDir = process.env['MASKRA_MODEL_DIR'];
  if (envDir && envDir.trim().length > 0) {
    const resolvedEnv = path.resolve(envDir.trim());
    if (!dirs.includes(resolvedEnv)) {
      dirs.push(resolvedEnv);
    }
  }

  // Priority 2: OS-standard user cache directory
  const home = os.homedir();
  let cacheDir: string;
  if (process.platform === 'win32') {
    const localAppData = process.env['LOCALAPPDATA'] || path.join(home, 'AppData', 'Local');
    cacheDir = path.join(localAppData, 'maskra', 'models');
  } else {
    cacheDir = process.env['XDG_CACHE_HOME']
      ? path.join(process.env['XDG_CACHE_HOME'], 'maskra', 'models')
      : path.join(home, '.cache', 'maskra', 'models');
  }
  if (!dirs.includes(cacheDir)) {
    dirs.push(cacheDir);
  }

  // Priority 3: Local bundled package directory
  try {
    const currentFile = fileURLToPath(import.meta.url);
    const packageRoot = path.resolve(path.dirname(currentFile), '../../../');
    const bundledDir = path.join(packageRoot, 'models');
    if (!dirs.includes(bundledDir)) {
      dirs.push(bundledDir);
    }
    const configsDir = path.join(packageRoot, 'configs', 'models');
    if (!dirs.includes(configsDir)) {
      dirs.push(configsDir);
    }
  } catch {
    // In bundled single executable or non-standard module loaders
  }

  // Adjacent to process.execPath (for standalone binary distribution)
  try {
    const execDir = path.dirname(process.execPath);
    const execModelsDir = path.join(execDir, 'models');
    if (!dirs.includes(execModelsDir)) {
      dirs.push(execModelsDir);
    }
    const execConfigsDir = path.join(execDir, 'configs', 'models');
    if (!dirs.includes(execConfigsDir)) {
      dirs.push(execConfigsDir);
    }
  } catch {
    // Ignore error
  }

  return dirs;
}

/**
 * Resolves the absolute path of a specific model file across candidate directories.
 */
export function resolveModelFile(fileName: string, explicitDir?: string): string | null {
  const candidateDirs = getCandidateModelDirs(explicitDir);

  for (const dir of candidateDirs) {
    const targetPath = path.join(dir, fileName);
    if (fs.existsSync(targetPath)) {
      try {
        fs.accessSync(targetPath, fs.constants.R_OK);
        return targetPath;
      } catch {
        // Not readable, continue searching
      }
    }
  }

  return null;
}

/**
 * Resolves full suite of OCR model artifacts (Detection, Recognition, Dictionary).
 */
export function resolveOcrArtifacts(explicitDir?: string): ModelResolutionResult {
  const searchedDirs = getCandidateModelDirs(explicitDir);
  const detPath = resolveModelFile(DEFAULT_DET_MODEL_NAME, explicitDir);
  const recPath = resolveModelFile(DEFAULT_REC_MODEL_NAME, explicitDir);
  const dictPath = resolveModelFile(DEFAULT_DICT_FILE_NAME, explicitDir);

  return {
    detPath,
    recPath,
    dictPath,
    isComplete: Boolean(detPath && recPath && dictPath),
    searchedDirs,
  };
}

/**
 * Ensures the system cache model directory exists and is writable.
 */
export function ensureModelCacheDir(): string {
  const home = os.homedir();
  let cacheDir: string;
  if (process.platform === 'win32') {
    const localAppData = process.env['LOCALAPPDATA'] || path.join(home, 'AppData', 'Local');
    cacheDir = path.join(localAppData, 'maskra', 'models');
  } else {
    cacheDir = process.env['XDG_CACHE_HOME']
      ? path.join(process.env['XDG_CACHE_HOME'], 'maskra', 'models')
      : path.join(home, '.cache', 'maskra', 'models');
  }

  if (!fs.existsSync(cacheDir)) {
    fs.mkdirSync(cacheDir, { recursive: true });
  }

  return cacheDir;
}
