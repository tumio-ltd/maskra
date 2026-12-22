import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_DET_MODEL_NAME,
  DEFAULT_DICT_FILE_NAME,
  DEFAULT_REC_MODEL_NAME,
  ensureModelCacheDir,
  getCandidateModelDirs,
  resolveModelFile,
  resolveOcrArtifacts,
} from '../../src/core/ocr/model_manager.js';

describe('WP-102.2 3-Tier Model Resolution Bus (RSK-08)', () => {
  const originalEnv = process.env['MASKRA_MODEL_DIR'];
  let tempTestDir: string;

  beforeEach(() => {
    tempTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'maskra-test-models-'));
  });

  afterEach(() => {
    if (originalEnv !== undefined) {
      process.env['MASKRA_MODEL_DIR'] = originalEnv;
    } else {
      delete process.env['MASKRA_MODEL_DIR'];
    }
    if (fs.existsSync(tempTestDir)) {
      fs.rmSync(tempTestDir, { recursive: true, force: true });
    }
  });

  it('should prioritize explicitDir over env variable and system cache', () => {
    process.env['MASKRA_MODEL_DIR'] = '/env/test/models';
    const dirs = getCandidateModelDirs('/explicit/test/models');

    expect(dirs[0]).toBe(path.resolve('/explicit/test/models'));
    expect(dirs[1]).toBe(path.resolve('/env/test/models'));
    expect(dirs.some((d) => d.includes('.cache'))).toBe(true);
  });

  it('should prioritize MASKRA_MODEL_DIR when no explicitDir is provided', () => {
    process.env['MASKRA_MODEL_DIR'] = tempTestDir;
    const dirs = getCandidateModelDirs();

    expect(dirs[0]).toBe(path.resolve(tempTestDir));
  });

  it('should successfully resolve model files when present in priority dir', () => {
    const fakeDetPath = path.join(tempTestDir, DEFAULT_DET_MODEL_NAME);
    fs.writeFileSync(fakeDetPath, 'dummy-det-model');

    const resolved = resolveModelFile(DEFAULT_DET_MODEL_NAME, tempTestDir);
    expect(resolved).toBe(fakeDetPath);
  });

  it('should return null when model file does not exist', () => {
    const resolved = resolveModelFile('non_existent_model.onnx', tempTestDir);
    expect(resolved).toBeNull();
  });

  it('should resolve full artifact suite and report completeness correctly', () => {
    const detPath = path.join(tempTestDir, DEFAULT_DET_MODEL_NAME);
    const recPath = path.join(tempTestDir, DEFAULT_REC_MODEL_NAME);
    const dictPath = path.join(tempTestDir, DEFAULT_DICT_FILE_NAME);

    fs.writeFileSync(detPath, 'dummy-det');
    fs.writeFileSync(recPath, 'dummy-rec');
    fs.writeFileSync(dictPath, 'dummy-dict');

    const result = resolveOcrArtifacts(tempTestDir);
    expect(result.isComplete).toBe(true);
    expect(result.detPath).toBe(detPath);
    expect(result.recPath).toBe(recPath);
    expect(result.dictPath).toBe(dictPath);
    expect(result.searchedDirs.length).toBeGreaterThan(0);
  });

  it('should report isComplete=false when some model files are missing', () => {
    const origXdg = process.env['XDG_CACHE_HOME'];
    process.env['XDG_CACHE_HOME'] = path.join(tempTestDir, 'empty_cache');
    try {
      const detPath = path.join(tempTestDir, DEFAULT_DET_MODEL_NAME);
      fs.writeFileSync(detPath, 'dummy-det');

      const result = resolveOcrArtifacts(tempTestDir);
      expect(result.isComplete).toBe(false);
      expect(result.detPath).toBe(detPath);
      expect(result.recPath).toBeNull();
    } finally {
      if (origXdg !== undefined) {
        process.env['XDG_CACHE_HOME'] = origXdg;
      } else {
        delete process.env['XDG_CACHE_HOME'];
      }
    }
  });

  it('should ensure model cache dir exists and returns an existing path', () => {
    const cacheDir = ensureModelCacheDir();
    expect(fs.existsSync(cacheDir)).toBe(true);
  });
});
