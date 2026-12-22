/**
 * Architectural Boundary, Secret Leak & Public OSS Slice Auditor (WP-118.4, DEC-06, Stage P1 P1-1-2)
 * Verifies:
 *  1. Open-source core codebase has zero dependencies on commercial `ee/` modules or `apps/desktop`.
 *  2. Zero committed private keys, tokens, or credentials.
 *  3. Isolated public OSS snapshot (`--build-oss-slice` / `--verify-oss-slice`) contains zero proprietary
 *     directories (`apps/desktop`, `design/`, `ee/`), strips `apps/*` from `pnpm-workspace.yaml`,
 *     declares `MIT` across all public manifests, and compiles standalone via `tsc --noEmit`.
 * @module scripts/check-boundaries
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT_DIR = process.cwd();
const SCAN_DIRS = ['src', 'tests', 'design', 'docs'];

export interface BoundaryViolation {
  file: string;
  line: number;
  type: string;
  detail: string;
}

const FORBIDDEN_IMPORT_PATTERNS = [
  /from\s+['"][^'"]*ee\//i,
  /import\s+['"][^'"]*ee\//i,
  /require\(['"][^'"]*ee\//i,
  /@maskra\/ee/i,
  /(?:from|import|require)\s*\(?\s*['"][^'"]*apps\/desktop/i,
];

const FORBIDDEN_SECRET_PATTERNS = [
  /-----BEGIN\s+(RSA|EC|DSA|OPENSSH|PGP)?\s*PRIVATE\s+KEY-----/,
  /ghp_[a-zA-Z0-9]{36}/,
  /github_pat_[a-zA-Z0-9_]{20,}/,
  /npm_[a-zA-Z0-9]{36}/,
  /AKIA[0-9A-Z]{16}/,
];

const PUBLIC_SLICE_ROOT_FILES = [
  'package.json',
  '.npmrc',
  'LICENSE',
  'README.md',
  'PRIVACY.md',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'CODE_OF_CONDUCT.md',
  'tsconfig.json',
  'eslint.config.js',
  'vitest.config.ts',
  'vitest.coverage-gate.config.ts',
  'pnpm-workspace.yaml',
  'Dockerfile',
  'Dockerfile.sidecar',
  'docker-compose.sidecar.yml',
];

const PUBLIC_SLICE_GITIGNORE = `# Dependencies
node_modules/
.pnpm-store/

# Build & compilation artifacts
dist/
*.tsbuildinfo

# Test & coverage outputs
coverage/
coverage-gate/
tests/fixtures/tmp_*/

# Packaging & temp files
*.tgz
tmp/
*.log

# OS & editor files
.DS_Store
Thumbs.db
.vscode/
.idea/

# Environment & secrets
.env
.env.*
!.env.example
`;

const PUBLIC_SLICE_DOCKERIGNORE = `node_modules/
dist/
target/
.git/
tests/
coverage/
coverage-gate/
tmp/
*.log
.DS_Store
.env
.env.*
`;

const PUBLIC_SLICE_EXCLUDED_TEST_PATTERNS = [
  /(^|\/)desktop_.*\.test\.ts$/,
  /(^|\/)canvas_engine\.test\.ts$/,
  /(^|\/)zero_egress_audit\.test\.ts$/,
  /(^|\/)offline_license\.test\.ts$/,
  /(^|\/)build_binary\.test\.ts$/,
  /(^|\/)m3_acceptance\.test\.ts$/,
  /(^|\/)synthetic_generator\.test\.ts$/,
  /(^|\/)benchmark_schema\.test\.ts$/,
  /(^|\/)benchmark_regression\.test\.ts$/,
  /(^|\/)oss_slice_boundary\.test\.ts$/,
];

function isExcludedOssTest(relPath: string): boolean {
  return PUBLIC_SLICE_EXCLUDED_TEST_PATTERNS.some((pattern) => pattern.test(relPath));
}

const PUBLIC_SLICE_DIRS = [
  'src',
  'packages/n8n-nodes-maskra',
  'packages/mcp-server',
  'configs',
  '.cursor-plugin',
  '.github/ISSUE_TEMPLATE',
];

const PUBLIC_SLICE_ALLOWED_SCRIPTS = [
  'scripts/audit-zero-egress.ts',
  'scripts/check-boundaries.ts',
  'scripts/verify-zero-plaintext-gate.ts',
  'scripts/verify-sidecar-soak.ts',
];

const PUBLIC_SLICE_ALLOWED_WORKFLOWS = ['.github/workflows/oss-publish.yml'];

const FORBIDDEN_OSS_SLICE_PREFIXES = [
  'apps/',
  'design/',
  'ee/',
  '.acceptance-runs/',
  'tests/acceptance/',
  '.github/workflows/desktop-release.yml',
  '.github/workflows/sync-to-public-oss.yml',
  'scripts/evaluate-',
];

/** Prunes private `apps/*` workspace entries when assembling the standalone public OSS repo. */
export function pruneWorkspaceYamlForOss(yamlContent: string): string {
  const lines = yamlContent.split(/\r?\n/);
  const filtered = lines.filter((line) => !/^\s*-\s*['"]?apps\/\*['"]?\s*$/.test(line));
  return filtered.join('\n').trimEnd() + '\n';
}

function scanDirectory(dir: string, rootDir: string, violations: BoundaryViolation[]): void {
  if (!fs.existsSync(dir)) return;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') {
        continue;
      }
      scanDirectory(fullPath, rootDir, violations);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name);
      if (['.ts', '.js', '.json', '.md', '.yml', '.yaml'].includes(ext)) {
        checkFile(fullPath, rootDir, violations);
      }
    }
  }
}

function checkFile(filePath: string, rootDir: string, violations: BoundaryViolation[]): void {
  const content = fs.readFileSync(filePath, 'utf-8');
  const lines = content.split('\n');
  const relativePath = path.relative(rootDir, filePath).replace(/\\/g, '/');
  const isScriptSelf = relativePath.includes('check-boundaries');
  const isSpecOrTestDoc =
    relativePath.startsWith('design/') ||
    relativePath.startsWith('tests/') ||
    relativePath.startsWith('docs/');

  lines.forEach((line, index) => {
    const lineNum = index + 1;

    if (!relativePath.startsWith('ee/') && !isScriptSelf && !isSpecOrTestDoc) {
      for (const pattern of FORBIDDEN_IMPORT_PATTERNS) {
        if (pattern.test(line)) {
          violations.push({
            file: relativePath,
            line: lineNum,
            type: 'DEPENDENCY_INVERSION_VIOLATION',
            detail: `Forbidden reference to private/EE scope: "${line.trim()}"`,
          });
        }
      }
    }

    if (!isScriptSelf) {
      for (const pattern of FORBIDDEN_SECRET_PATTERNS) {
        if (pattern.test(line)) {
          violations.push({
            file: relativePath,
            line: lineNum,
            type: 'SECRET_LEAK_RISK',
            detail: `Possible private key or token pattern detected: "${line.trim().slice(0, 40)}..."`,
          });
        }
      }
    }
  });
}

function copyDirFiltered(
  srcDir: string,
  destDir: string,
  skipFile?: (relPath: string) => boolean
): number {
  if (!fs.existsSync(srcDir)) return 0;
  let copied = 0;

  function walk(currentSrc: string, currentDest: string): void {
    fs.mkdirSync(currentDest, { recursive: true });
    for (const entry of fs.readdirSync(currentSrc, { withFileTypes: true })) {
      if (
        entry.name === 'node_modules' ||
        entry.name === 'dist' ||
        entry.name === 'target' ||
        entry.name === '.git' ||
        entry.name === 'coverage'
      ) {
        continue;
      }
      const nextSrc = path.join(currentSrc, entry.name);
      const nextDest = path.join(currentDest, entry.name);
      const rel = path.relative(srcDir, nextSrc).replace(/\\/g, '/');
      if (skipFile && skipFile(rel)) continue;

      if (entry.isDirectory()) {
        walk(nextSrc, nextDest);
      } else if (entry.isFile()) {
        fs.copyFileSync(nextSrc, nextDest);
        copied += 1;
      }
    }
  }

  walk(srcDir, destDir);
  return copied;
}

/**
 * Builds an isolated clean public MIT OSS slice at `outDir` using a strict allowlist,
 * stripping `apps/desktop`, `design/`, `ee/`, private/desktop tests, and `apps/*` workspaces,
 * writing a minimal public `.gitignore`, and optionally generating a clean `pnpm-lock.yaml`.
 */
export function buildOssSlice(
  sourceDir: string,
  outDir: string,
  options: { generateLockfile?: boolean } = {}
): { copiedFiles: number; rewrittenWorkspace: boolean; generatedLockfile: boolean } {
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(outDir, { recursive: true });
  let copiedFiles = 0;

  for (const relFile of PUBLIC_SLICE_ROOT_FILES) {
    const srcPath = path.join(sourceDir, relFile);
    if (!fs.existsSync(srcPath)) continue;
    const destPath = path.join(outDir, relFile);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.copyFileSync(srcPath, destPath);
    copiedFiles += 1;
  }

  // Write clean generic OSS ignore files without internal repository paths or comments
  fs.writeFileSync(path.join(outDir, '.gitignore'), PUBLIC_SLICE_GITIGNORE, 'utf-8');
  fs.writeFileSync(path.join(outDir, '.dockerignore'), PUBLIC_SLICE_DOCKERIGNORE, 'utf-8');
  copiedFiles += 2;

  for (const relDir of PUBLIC_SLICE_DIRS) {
    copiedFiles += copyDirFiltered(path.join(sourceDir, relDir), path.join(outDir, relDir));
  }

  for (const relPath of [...PUBLIC_SLICE_ALLOWED_SCRIPTS, ...PUBLIC_SLICE_ALLOWED_WORKFLOWS]) {
    const srcPath = path.join(sourceDir, relPath);
    if (!fs.existsSync(srcPath)) continue;
    const destPath = path.join(outDir, relPath);
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    fs.copyFileSync(srcPath, destPath);
    copiedFiles += 1;
  }

  for (const testSub of ['tests/unit', 'tests/stress', 'tests/e2e']) {
    copiedFiles += copyDirFiltered(
      path.join(sourceDir, testSub),
      path.join(outDir, testSub),
      (rel) => isExcludedOssTest(rel)
    );
  }

  const workspacePath = path.join(outDir, 'pnpm-workspace.yaml');
  let rewrittenWorkspace = false;
  if (fs.existsSync(workspacePath)) {
    const original = fs.readFileSync(workspacePath, 'utf-8');
    fs.writeFileSync(workspacePath, pruneWorkspaceYamlForOss(original), 'utf-8');
    rewrittenWorkspace = true;
  }

  let generatedLockfile = false;
  if (options.generateLockfile) {
    execFileSync('pnpm', ['install', '--lockfile-only', '--ignore-scripts'], {
      cwd: outDir,
      stdio: 'pipe',
    });
    generatedLockfile = fs.existsSync(path.join(outDir, 'pnpm-lock.yaml'));
    if (generatedLockfile) {
      copiedFiles += 1;
    }
  }

  return { copiedFiles, rewrittenWorkspace, generatedLockfile };
}

function collectRelativeFiles(baseDir: string): string[] {
  const results: string[] = [];
  function walk(dir: string): void {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        results.push(path.relative(baseDir, full).replace(/\\/g, '/'));
      }
    }
  }
  walk(baseDir);
  return results;
}

/**
 * Audits an isolated OSS slice directory for forbidden private files, MIT manifests,
 * stripped `pnpm-workspace.yaml`, zero leaked secrets, and optional standalone `tsc --noEmit`.
 */
export function verifyOssSlice(
  targetDir: string,
  options: { runTypecheck?: boolean; nodeModulesSourceDir?: string } = {}
): { ok: boolean; errors: string[]; checkedFiles: number } {
  const errors: string[] = [];
  if (!fs.existsSync(targetDir)) {
    return { ok: false, errors: [`Slice directory does not exist: ${targetDir}`], checkedFiles: 0 };
  }

  const files = collectRelativeFiles(targetDir);
  for (const rel of files) {
    for (const prefix of FORBIDDEN_OSS_SLICE_PREFIXES) {
      if (rel.startsWith(prefix)) {
        errors.push(`Forbidden private path in OSS slice: ${rel}`);
      }
    }
    if (isExcludedOssTest(rel)) {
      errors.push(`Forbidden private/monorepo-only test in OSS slice: ${rel}`);
    }
  }

  const workspacePath = path.join(targetDir, 'pnpm-workspace.yaml');
  if (!fs.existsSync(workspacePath)) {
    errors.push('Missing pnpm-workspace.yaml in OSS slice');
  } else {
    const ws = fs.readFileSync(workspacePath, 'utf-8');
    if (/^\s*-\s*['"]?apps\/\*['"]?/m.test(ws)) {
      errors.push('pnpm-workspace.yaml in OSS slice still references private apps/* workspace');
    }
  }

  if (!fs.existsSync(path.join(targetDir, '.npmrc'))) {
    errors.push('Missing .npmrc in OSS slice');
  }

  if (!fs.existsSync(path.join(targetDir, '.gitignore'))) {
    errors.push('Missing .gitignore in OSS slice');
  } else {
    const gitignore = fs.readFileSync(path.join(targetDir, '.gitignore'), 'utf-8');
    if (/m2_acceptance|reference\/|apps\/desktop/i.test(gitignore)) {
      errors.push('OSS slice .gitignore leaks private repository paths');
    }
  }

  if (!fs.existsSync(path.join(targetDir, '.dockerignore'))) {
    errors.push('Missing .dockerignore in OSS slice');
  } else {
    const dockerignore = fs.readFileSync(path.join(targetDir, '.dockerignore'), 'utf-8');
    if (/m2_acceptance|reference\/|design\/|apps\/desktop/i.test(dockerignore)) {
      errors.push('OSS slice .dockerignore leaks private repository paths');
    }
  }

  const lockfilePath = path.join(targetDir, 'pnpm-lock.yaml');
  if (!fs.existsSync(lockfilePath)) {
    errors.push('Missing pnpm-lock.yaml in OSS slice');
  } else {
    const lockfile = fs.readFileSync(lockfilePath, 'utf-8');
    if (/apps\/desktop/i.test(lockfile)) {
      errors.push('pnpm-lock.yaml in OSS slice still references private apps/desktop workspace');
    }
  }

  for (const manifestRel of [
    'package.json',
    'packages/n8n-nodes-maskra/package.json',
    'packages/mcp-server/package.json',
  ]) {
    const manifestPath = path.join(targetDir, manifestRel);
    if (!fs.existsSync(manifestPath)) {
      errors.push(`Missing MIT package manifest: ${manifestRel}`);
      continue;
    }
    const pkg = JSON.parse(fs.readFileSync(manifestPath, 'utf-8')) as {
      license?: string;
      dependencies?: Record<string, string>;
    };
    if (pkg.license !== 'MIT') {
      errors.push(`Package ${manifestRel} license must be "MIT", received "${pkg.license}"`);
    }
    if (manifestRel !== 'package.json' && Object.keys(pkg.dependencies ?? {}).length > 0) {
      errors.push(`Ecosystem package ${manifestRel} must keep empty dependencies ({})`);
    }
  }

  const sliceViolations: BoundaryViolation[] = [];
  scanDirectory(targetDir, targetDir, sliceViolations);
  for (const v of sliceViolations) {
    errors.push(`[${v.type}] ${v.file}:${v.line} - ${v.detail}`);
  }

  if (options.runTypecheck) {
    const nodeModulesSrc = path.join(options.nodeModulesSourceDir ?? ROOT_DIR, 'node_modules');
    const sliceNodeModules = path.join(targetDir, 'node_modules');
    let createdSymlink = false;
    try {
      if (!fs.existsSync(sliceNodeModules) && fs.existsSync(nodeModulesSrc)) {
        fs.symlinkSync(nodeModulesSrc, sliceNodeModules, 'dir');
        createdSymlink = true;
      }
      const tscBin = path.join(nodeModulesSrc, '.bin', 'tsc');
      execFileSync(tscBin, ['-p', path.join(targetDir, 'tsconfig.json'), '--noEmit'], {
        cwd: targetDir,
        stdio: 'pipe',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Standalone OSS slice tsc --noEmit failed: ${msg}`);
    } finally {
      if (createdSymlink && fs.existsSync(sliceNodeModules)) {
        fs.unlinkSync(sliceNodeModules);
      }
    }
  }

  return { ok: errors.length === 0, errors, checkedFiles: files.length };
}

function runCli(): void {
  const args = process.argv.slice(2);
  const buildIdx = args.indexOf('--build-oss-slice');
  const verifyIdx = args.indexOf('--verify-oss-slice');
  const runTypecheck = args.includes('--typecheck');

  if (buildIdx !== -1) {
    const outDir = args[buildIdx + 1];
    if (!outDir) {
      console.error('Error: --build-oss-slice requires a target directory path');
      process.exit(1);
    }
    const skipLockfile = args.includes('--skip-lockfile');
    const res = buildOssSlice(ROOT_DIR, path.resolve(outDir), {
      generateLockfile: !skipLockfile,
    });
    console.log(
      `✅ Built clean OSS slice at ${path.resolve(outDir)} (${res.copiedFiles} files, workspace pruned: ${res.rewrittenWorkspace}, lockfile generated: ${res.generatedLockfile})`
    );
    if (verifyIdx === -1) {
      process.exit(0);
    }
  }

  if (verifyIdx !== -1) {
    const targetDir = args[verifyIdx + 1];
    if (!targetDir) {
      console.error('Error: --verify-oss-slice requires a target directory path');
      process.exit(1);
    }
    const audit = verifyOssSlice(path.resolve(targetDir), { runTypecheck });
    if (!audit.ok) {
      console.error(`\n❌ OSS Slice Audit failed with ${audit.errors.length} error(s):`);
      for (const e of audit.errors) {
        console.error(`  - ${e}`);
      }
      process.exit(1);
    }
    console.log(
      `✅ OSS Slice Audit Passed (${audit.checkedFiles} files, zero private leaks, MIT verified${runTypecheck ? ', tsc --noEmit passed' : ''}).`
    );
    process.exit(0);
  }

  console.log('🔍 Running Maskra Open-Source Architectural Boundary Audit...');
  const violations: BoundaryViolation[] = [];
  for (const dir of SCAN_DIRS) {
    scanDirectory(path.join(ROOT_DIR, dir), ROOT_DIR, violations);
  }

  if (violations.length > 0) {
    console.error(`\n❌ Found ${violations.length} boundary or security violations:`);
    for (const v of violations) {
      console.error(`  [${v.type}] ${v.file}:${v.line} - ${v.detail}`);
    }
    process.exit(1);
  } else {
    console.log('✅ Boundary Audit Passed: Zero EE dependencies, zero leaked credentials detected.');
    process.exit(0);
  }
}

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isEntrypoint) {
  runCli();
}
