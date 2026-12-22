/**
 * Native C++ Addon Dynamic Linker & External Cohesive Loader (WP-119 / RSK-01 / RSK-10)
 * Resolves and loads precompiled native binaries (onnxruntime, sharp/libvips)
 * across standalone Bun/Node compiled executables and standard development environments.
 * @module maskra/core/utils/native-loader
 */

import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export interface NativeBindingResolution {
  bindingPath: string;
  source: 'adjacent_lib' | 'adjacent_root' | 'user_cache' | 'node_modules' | 'fallback';
}

/**
 * Detects whether the current process is running inside a compiled standalone executable.
 */
export function isCompiledBinary(): boolean {
  const execName = path.basename(process.execPath).toLowerCase();
  return (
    execName.startsWith('maskra') ||
    execName.includes('maskra-') ||
    Boolean(process.env['MASKRA_STANDALONE']) ||
    // @ts-expect-error - Bun runtime specific check
    Boolean(typeof Bun !== 'undefined' && Bun.isStandaloneExecutable)
  );
}

/**
 * Returns candidate search directories for external cohesive native libraries in precedence order:
 * 1. Adjacent lib directory: <execPathDir>/lib
 * 2. Adjacent root directory: <execPathDir>
 * 3. User local cache: ~/.maskra/native/<version>/
 * 4. Development workspace: <cwd>/dist/bin/<target>/lib
 */
export function getCandidateNativeDirs(): string[] {
  const dirs: string[] = [];
  const execDir = path.dirname(process.execPath);

  // Priority 1: <execDir>/lib (external cohesive distribution standard)
  dirs.push(path.join(execDir, 'lib'));

  // Priority 2: <execDir> (co-located flat layout)
  dirs.push(execDir);

  // Priority 3: Custom environment override
  if (process.env['MASKRA_NATIVE_DIR']) {
    dirs.push(path.resolve(process.env['MASKRA_NATIVE_DIR'].trim()));
  }

  // Priority 4: User local cache directory
  const home = os.homedir();
  const cacheBase =
    process.platform === 'win32'
      ? process.env['LOCALAPPDATA'] || path.join(home, 'AppData', 'Local')
      : path.join(home, '.maskra');
  dirs.push(path.join(cacheBase, 'native'));

  // Priority 5: CWD dist paths (for test execution)
  const cwd = process.cwd();
  dirs.push(path.join(cwd, 'dist', 'bin', 'linux-x64', 'lib'));
  dirs.push(path.join(cwd, 'dist', 'bin', 'linux-arm64', 'lib'));
  dirs.push(path.join(cwd, 'dist', 'bin', 'darwin-arm64', 'lib'));
  dirs.push(path.join(cwd, 'dist', 'bin', 'darwin-x64', 'lib'));
  dirs.push(path.join(cwd, 'dist', 'bin', 'win-x64', 'lib'));

  return dirs;
}

/**
 * Resolves the physical path of a native dynamic binding (.node, .so, .dylib, .dll).
 */
export function resolveNativeBindingPath(bindingName: string): NativeBindingResolution {
  const candidateDirs = getCandidateNativeDirs();

  // Try standard candidate directories
  for (let i = 0; i < candidateDirs.length; i++) {
    const dir = candidateDirs[i]!;
    const candidate = path.join(dir, bindingName);
    if (fs.existsSync(candidate)) {
      const source: NativeBindingResolution['source'] =
        i === 0 ? 'adjacent_lib' : i === 1 ? 'adjacent_root' : 'user_cache';
      return { bindingPath: candidate, source };
    }
  }

  // Development node_modules search fallback
  const nodeModulesPath = findInNodeModules(bindingName);
  if (nodeModulesPath) {
    return { bindingPath: nodeModulesPath, source: 'node_modules' };
  }

  throw new Error(
    `[NativeLoader] Cannot find native binding "${bindingName}". Searched in:\n` +
      candidateDirs.map((d) => `  - ${d}`).join('\n')
  );
}

/**
 * Searches development node_modules for native addon bindings.
 */
function findInNodeModules(bindingName: string): string | null {
  const searchRoots = [process.cwd(), path.resolve(__dirname, '../../../')];

  for (const root of searchRoots) {
    if (bindingName.includes('onnxruntime')) {
      const ortCandidate = path.join(
        root,
        'node_modules/onnxruntime-node/bin/napi-v6',
        process.platform,
        process.arch,
        bindingName
      );
      if (fs.existsSync(ortCandidate)) return ortCandidate;
    }

    if (bindingName.includes('sharp')) {
      const sharpDir = path.join(root, 'node_modules/@img');
      if (fs.existsSync(sharpDir)) {
        try {
          const files = fs.readdirSync(sharpDir);
          for (const pkg of files) {
            const p = path.join(sharpDir, pkg, 'lib', bindingName);
            if (fs.existsSync(p)) return p;
          }
        } catch {
          // Ignore read errors
        }
      }
    }
  }

  return null;
}

/**
 * Safely dlopen a native module into an export object.
 */
export function loadNativeAddon<T = unknown>(bindingPath: string): T {
  const mod: { exports: unknown } = { exports: {} };
  try {
    process.dlopen(mod, bindingPath);
    return mod.exports as T;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`[NativeLoader] Failed to dlopen native addon at "${bindingPath}": ${msg}`);
  }
}
