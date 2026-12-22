#!/usr/bin/env node
/**
 * Maskra Unified Command-Line Interface (WP-117 / TC-610)
 * Provides single-image and batch document redaction with terminal status indicators.
 * @module maskra/cli
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { Command, Option } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import { MaskraPipeline } from '../core/pipeline/maskra-pipeline.js';
import type { IMaskraPipeline } from '../core/types/pipeline.js';
import { scrubError } from '../core/security/scrubber.js';
import {
  exportAuditReport,
  formatAuditReportPath,
} from '../core/audit/audit-generator.js';
import type { MaskStrategy, SupportedLanguage, PiiEntityType } from '../core/types/pii.js';
import { MaskraError } from '../core/types/error.js';
import { MASKRA_VERSION } from '../index.js';
import {
  DEFAULT_HTTP_HOST,
  DEFAULT_HTTP_PORT,
  DEFAULT_MAX_BODY_BYTES,
  startMaskraHttpServer,
} from './http-server.js';

export interface ServeCliOptions {
  host?: string;
  port?: string;
  token?: string;
  allowRemote?: boolean;
  maxBodyMb?: string;
}

export interface CliOptions {
  input?: string;
  file?: string;
  output?: string;
  dir?: string;
  outdir?: string;
  lang?: string;
  entities?: string;
  strategy?: string;
  report?: boolean;
  concurrency?: string;
  whitelist?: string;
  paddingRatio?: string;
  padding?: string;
  profile?: string;
  corporateExemptionLevel?: string;
  maskVehicleId?: boolean;
  strict?: boolean;
}

/**
 * Builds the Commander program instance
 */
export function buildCliProgram(): Command {
  const program = new Command('maskra');

  program
    .version(MASKRA_VERSION, '-v, --version', 'Display version number')
    .description('Zero-Python native visual document redaction and PII masking engine')
    .option('-i, --input <path>', 'Path to input document image file')
    .option('--file <path>', 'Alias for --input')
    .option('-o, --output <file>', 'Path to output redacted image file')
    .option('-d, --dir <directory>', 'Batch redaction directory')
    .option('-O, --outdir <directory>', 'Batch output directory (default: ./redacted_output)')
    .addOption(
      new Option('-s, --strategy <choice>', 'Masking visual style')
        .choices(['black_box', 'pixelate', 'blur'])
        .default('black_box')
    )
    .addOption(
      new Option('-l, --lang <mode>', 'Language detection mode')
        .choices(['auto', 'zh', 'en', 'multilingual'])
        .default('auto')
    )
    .option('-e, --entities <list>', 'Comma-separated PII entity types to mask')
    .option('-w, --whitelist <file>', 'Path to custom whitelist JSON file')
    .option('-p, --padding-ratio <ratio>', 'Adaptive coordinate padding ratio', '0.04')
    .option('--padding <px>', 'Fixed coordinate padding in pixels')
    .addOption(
      new Option('--profile <name|path>', 'Document template profile')
        .choices([
          'insurance_policy',
          'commercial_contract',
          'vat_invoice',
          'hr_resume',
          'chat_screenshot',
        ])
    )
    .addOption(
      new Option(
        '--corporate-exemption-level <level>',
        'Corporate entity exemption strictness level'
      )
        .choices(['strict', 'balanced', 'permissive'])
        .default('balanced')
    )
    .option(
      '--strict',
      'Fail with error exit code if any detected entity has invalid coordinates and fails physical rendering',
      false
    )
    .option(
      '--mask-vehicle-id',
      'Redact vehicle identification (plate number, VIN, engine number)',
      true
    )
    .option(
      '--no-mask-vehicle-id',
      'Do not redact vehicle identification (plate number, VIN, engine number)'
    )
    .option('-c, --concurrency <num>', 'Concurrency thread pool limit', '4')
    .option('-r, --report', 'Generate compliance audit JSON report', true)
    .option('--no-report', 'Disable compliance audit JSON report')
    .action(() => {
      // Handled synchronously in runCli after parse
    });

  program
    .command('serve')
    .description('Start zero-egress local HTTP Sidecar daemon for n8n, Dify, and MCP integration')
    .option('--host <host>', 'Loopback bind host address', DEFAULT_HTTP_HOST)
    .option('-p, --port <port>', 'HTTP listening port', String(DEFAULT_HTTP_PORT))
    .option('--token <secret>', 'Optional Bearer auth token (or env MASKRA_SIDECAR_TOKEN)')
    .option(
      '--allow-remote',
      'Allow non-loopback host binding (requires --token for mandatory authentication)',
      false
    )
    .option(
      '--max-body-mb <mb>',
      'Maximum JSON request payload size in megabytes',
      String(DEFAULT_MAX_BODY_BYTES / (1024 * 1024))
    )
    .action(() => {
      // Handled in runCli when argv[2] === 'serve'
    });

  return program;
}

/**
 * Resolves output file path from input path
 */
export function resolveOutputPath(inputPath: string, userOutput?: string): string {
  if (userOutput) {
    return path.resolve(userOutput);
  }
  const dir = path.dirname(inputPath);
  const ext = path.extname(inputPath);
  const base = path.basename(inputPath, ext);
  return path.join(dir, `${base}_redacted${ext}`);
}

/**
 * Executes CLI command workflow
 * @param argv Command-line arguments array (defaults to process.argv)
 * @param isSilent Suppress console outputs (useful for unit testing)
 * @returns Exit code: 0 = Success, 1 = Operational/Business error, 2 = System/Environment error
 */
export async function runCli(
  argv = process.argv,
  isSilent = false,
  customPipeline?: IMaskraPipeline
): Promise<number> {
  const program = buildCliProgram();
  program.exitOverride();

  try {
    program.parse(argv);
  } catch (err: unknown) {
    const errorObj = err as { code?: string; message?: string };
    if (
      errorObj.code === 'commander.helpDisplayed' ||
      errorObj.code === 'commander.version'
    ) {
      return 0;
    }
    if (!isSilent) {
      console.error(chalk.red(`Error: ${errorObj.message || String(err)}`));
    }
    return 1;
  }

  // Handle `maskra serve` subcommand before standard single/batch input validation
  if (argv[2] === 'serve') {
    const serveCmd = program.commands.find((c) => c.name() === 'serve');
    const serveOpts = serveCmd ? serveCmd.opts<ServeCliOptions>() : {};
    const host = serveOpts.host || DEFAULT_HTTP_HOST;
    const port = Number.parseInt(serveOpts.port || String(DEFAULT_HTTP_PORT), 10);
    const maxBodyMb = Number.parseFloat(serveOpts.maxBodyMb || '32');
    const maxBodyBytes =
      Number.isFinite(maxBodyMb) && maxBodyMb > 0
        ? Math.floor(maxBodyMb * 1024 * 1024)
        : DEFAULT_MAX_BODY_BYTES;

    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      if (!isSilent) {
        console.error(chalk.red(`Error: Invalid port "${serveOpts.port}"`));
      }
      return 1;
    }

    try {
      const handle = await startMaskraHttpServer({
        host,
        port,
        token: serveOpts.token || process.env.MASKRA_SIDECAR_TOKEN,
        allowRemote: Boolean(serveOpts.allowRemote),
        maxBodyBytes,
        pipeline: customPipeline,
      });

      if (!isSilent) {
        console.log(chalk.green(`🛡️  Maskra Local HTTP Sidecar listening at ${handle.url}`));
      }

      await new Promise<void>((resolve) => {
        const shutdown = () => {
          void handle.close().finally(resolve);
        };
        process.once('SIGINT', shutdown);
        process.once('SIGTERM', shutdown);
      });
      return 0;
    } catch (err: unknown) {
      if (!isSilent) {
        console.error(chalk.red(`Error: ${scrubError(err)}`));
      }
      return 1;
    }
  }

  const options = program.opts<CliOptions>();
  const inputFilePath = options.input || options.file;

  if (!inputFilePath && !options.dir) {
    if (!isSilent) {
      console.error(chalk.red('Error: Missing required option -i, --input or --file'));
      program.outputHelp();
    }
    return 1;
  }

  // Single-image workflow
  if (inputFilePath) {
    const resolvedInput = path.resolve(inputFilePath);
    try {
      await fs.access(resolvedInput);
    } catch {
      if (!isSilent) {
        console.error(chalk.red(`Error: Input file does not exist: ${resolvedInput}`));
      }
      return 1;
    }

    const resolvedOutput = resolveOutputPath(resolvedInput, options.output);
    const spinner = isSilent ? null : ora(`Redacting ${path.basename(resolvedInput)}...`).start();

    try {
      const inputBuffer = await fs.readFile(resolvedInput);

      // Load custom whitelist if provided
      let customWhitelistTerms: string[] | undefined;
      if (options.whitelist) {
        const whitelistPath = path.resolve(options.whitelist);
        try {
          const content = await fs.readFile(whitelistPath, 'utf-8');
          const parsed = JSON.parse(content) as unknown;
          if (Array.isArray(parsed)) {
            customWhitelistTerms = parsed as string[];
          } else if (
            parsed &&
            typeof parsed === 'object' &&
            Array.isArray((parsed as { whitelist?: unknown[] }).whitelist)
          ) {
            customWhitelistTerms = (parsed as { whitelist: string[] }).whitelist;
          }
        } catch (wErr) {
          spinner?.fail(chalk.red(`Failed to load whitelist from ${whitelistPath}`));
          if (!isSilent) {
            console.error(chalk.red(scrubError(wErr)));
          }
          return 1;
        }
      }

      // Parse entities list if provided
      let entityFilter: PiiEntityType[] | undefined;
      if (options.entities) {
        entityFilter = options.entities
          .split(',')
          .map((e) => e.trim().toUpperCase() as PiiEntityType)
          .filter(Boolean);
      }

      const paddingRatio = options.paddingRatio
        ? parseFloat(options.paddingRatio)
        : 0.04;

      const pipeline = customPipeline ?? new MaskraPipeline();
      const tStart = performance.now();

      const result = await pipeline.redact(inputBuffer, {
        strategy: (options.strategy as MaskStrategy) ?? 'black_box',
        lang: (options.lang as SupportedLanguage) ?? 'auto',
        entities: entityFilter,
        whitelist: customWhitelistTerms,
        paddingRatio,
        profile: options.profile as any, // eslint-disable-line @typescript-eslint/no-explicit-any
        corporateExemptionLevel: options.corporateExemptionLevel as any, // eslint-disable-line @typescript-eslint/no-explicit-any
        maskVehicleId: options.maskVehicleId,
        generateAuditReport: options.report !== false,
        strict: Boolean(options.strict),
      });

      const durationMs = performance.now() - tStart;

      // Strict safety check fallback in CLI
      if (options.strict && (result.invalidMasksCount ?? 0) > 0) {
        spinner?.fail(
          chalk.red(
            `Strict safety gate failed: ${result.invalidMasksCount} entity(ies) failed physical rendering due to invalid coordinates`
          )
        );
        return 1;
      }

      // Save redacted output file
      await fs.mkdir(path.dirname(resolvedOutput), { recursive: true });
      await fs.writeFile(resolvedOutput, result.redactedImageBuffer);

      // Save audit report JSON if generated
      let auditJsonPath: string | undefined;
      if (result.auditRecord && options.report !== false) {
        auditJsonPath = formatAuditReportPath(resolvedOutput);
        await exportAuditReport(result.auditRecord, auditJsonPath);
      }

      spinner?.succeed(
        chalk.green(
          `Successfully redacted ${path.basename(resolvedInput)} in ${durationMs.toFixed(1)}ms`
        )
      );

      if (!isSilent) {
        console.log('');
        console.log(chalk.bold('Redaction Summary:'));
        console.log(`  ${chalk.gray('• Output:')}    ${chalk.cyan(resolvedOutput)}`);
        if (auditJsonPath) {
          console.log(`  ${chalk.gray('• Audit:')}     ${chalk.cyan(auditJsonPath)}`);
        }
        if (result.masksDetectedCount !== undefined) {
          console.log(
            `  ${chalk.gray('• Detected:')}  ${chalk.cyan(result.masksDetectedCount)} entities`
          );
        }
        console.log(
          `  ${chalk.gray('• Rendered:')}  ${chalk.green(result.masksAppliedCount)} regions physically masked`
        );
        if ((result.invalidMasksCount ?? 0) > 0) {
          console.log(
            `  ${chalk.yellow('⚠️ Warning:')}   ${chalk.yellow(`${result.invalidMasksCount} region(s) SKIPPED due to invalid coordinates!`)}`
          );
          if (result.warnings && result.warnings.length > 0) {
            for (const w of result.warnings) {
              console.log(`    ${chalk.gray('-')} ${chalk.yellow(w)}`);
            }
          }
        }
        console.log(`  ${chalk.gray('• Latency:')}   ${chalk.green(`${durationMs.toFixed(1)}ms`)}`);
      }

      return 0;
    } catch (err) {
      spinner?.fail(chalk.red('Redaction failed'));
      const safeMessage = scrubError(err);
      if (!isSilent) {
        console.error(chalk.red(safeMessage));
      }

      // Operational errors return 1, system/unhandled crashes return 2
      if (err instanceof MaskraError) {
        return 1;
      }
      return 2;
    }
  }

  return 0;
}

// Automatically invoke if executed directly from node CLI
if (
  process.argv[1] &&
  (path.resolve(process.argv[1]) === path.resolve(import.meta.filename ?? '') ||
    path.basename(process.argv[1]).includes('maskra'))
) {
  runCli(process.argv)
    .then((code) => {
      if (code !== 0) {
        process.exit(code);
      }
    })
    .catch((fatalErr) => {
      console.error(chalk.red(scrubError(fatalErr)));
      process.exit(2);
    });
}
