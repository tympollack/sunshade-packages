#!/usr/bin/env node
import { auditPublicEnv, DEFAULT_PUBLIC_ENV_PREFIXES } from './env';
import { scanPathsForExposedSecrets } from './scan';

export interface SecurityCliOptions {
  command: 'env' | 'scan' | 'help';
  json: boolean;
  paths: string[];
  includeNodeModules: boolean;
  extensions?: string[];
  maxFileBytes?: number;
  publicPrefixes?: string[];
}

function takeOptionValue(argv: string[], index: number, flag: string): { value: string; nextIndex: number } {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`);
  }
  return { value, nextIndex: index + 1 };
}

export function parseCliArgs(argv: string[]): SecurityCliOptions {
  const options: SecurityCliOptions = {
    command: 'help',
    json: false,
    paths: [],
    includeNodeModules: false,
  };

  let index = 0;
  const first = argv[0];
  if (first === 'env' || first === 'scan') {
    options.command = first;
    index = 1;
  } else if (first === '--help' || first === '-h' || first === undefined) {
    return options;
  } else {
    throw new Error(`Unknown command: ${first}`);
  }

  for (let i = index; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--json') {
      options.json = true;
    } else if (arg === '--include-node-modules') {
      options.includeNodeModules = true;
    } else if (arg === '--ext') {
      const taken = takeOptionValue(argv, i, arg);
      options.extensions = taken.value.split(',').map((ext) => ext.trim()).filter(Boolean).map((ext) => ext.startsWith('.') ? ext : `.${ext}`);
      i = taken.nextIndex;
    } else if (arg === '--max-file-bytes') {
      const taken = takeOptionValue(argv, i, arg);
      const parsed = Number.parseInt(taken.value, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        throw new Error(`Invalid --max-file-bytes value: ${taken.value}`);
      }
      options.maxFileBytes = parsed;
      i = taken.nextIndex;
    } else if (arg === '--prefix') {
      const taken = takeOptionValue(argv, i, arg);
      options.publicPrefixes = [...(options.publicPrefixes || []), taken.value];
      i = taken.nextIndex;
    } else if (arg === '--help' || arg === '-h') {
      options.command = 'help';
    } else if (options.command === 'scan' && !arg.startsWith('--')) {
      options.paths.push(arg);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  return options;
}

export function printHelp(): void {
  console.log(`@digitalcanopy/security audit CLI

Usage:
  sunshade-security-audit env [--json] [--prefix NEXT_PUBLIC_]
  sunshade-security-audit scan <path...> [--json] [--ext js,mjs,html,json,map]

Commands:
  env                 Audit public environment variable names for secret-like credentials.
  scan                Scan client bundle or static output files for high-confidence secret material. Fails when no files are scanned.

Options:
  --json              Emit machine-readable JSON.
  --prefix <prefix>   Additional public env prefix for env audits; repeatable.
  --ext <list>        Comma-separated extensions for scan (defaults to js,mjs,cjs,html,htm,json,map).
  --max-file-bytes    Maximum file size scanned; larger eligible files fail coverage (default 15728640).
  --include-node-modules  Include node_modules when scanning recursively.
  -h, --help          Show this help message

The CLI reports variable names, finding kinds, file paths, and indexes only. It never prints secret values.`);
}

export async function main(
  argv: string[] = typeof process !== 'undefined' ? process.argv.slice(2) : [],
  env: Record<string, string | undefined> = typeof process !== 'undefined' ? process.env : {}
): Promise<number> {
  const options = parseCliArgs(argv);
  if (options.command === 'help') {
    printHelp();
    return 0;
  }

  if (options.command === 'env') {
    const findings = auditPublicEnv(env, {
      prefixes: [...DEFAULT_PUBLIC_ENV_PREFIXES, ...(options.publicPrefixes || [])],
    });
    if (options.json) {
      console.log(JSON.stringify({ ok: findings.length === 0, findings }, null, 2));
    } else if (findings.length === 0) {
      console.log('[canopy-security] No sensitive public environment variable names detected.');
    } else {
      console.error(`[canopy-security] Sensitive public environment variable names detected: ${findings.length}`);
      for (const finding of findings) {
        console.error(`  ${finding.severity.toUpperCase()} ${finding.name} (${finding.rule})`);
      }
    }
    return findings.length === 0 ? 0 : 1;
  }

  if (options.paths.length === 0) {
    throw new Error('scan requires at least one file or directory path');
  }

  const result = scanPathsForExposedSecrets(options.paths, {
    cwd: typeof process !== 'undefined' ? process.cwd() : undefined,
    includeNodeModules: options.includeNodeModules,
    extensions: options.extensions,
    maxFileBytes: options.maxFileBytes,
  });

  const scanIncomplete = result.coverageIssues.length > 0 || result.oversizedFiles.length > 0 || result.errors.length > 0;
  const payload = {
    ok: result.findings.length === 0 && !scanIncomplete,
    filesScanned: result.filesScanned,
    filesSkipped: result.filesSkipped,
    findings: result.findings,
    oversizedFiles: result.oversizedFiles,
    coverageIssues: result.coverageIssues,
    errors: result.errors,
  };

  if (options.json) {
    console.log(JSON.stringify(payload, null, 2));
  } else {
    if (result.findings.length === 0 && !scanIncomplete) {
      console.log(`[canopy-security] No high-confidence secrets detected in ${result.filesScanned} scanned files.`);
    } else {
      if (result.findings.length === 0) {
        console.error('[canopy-security] No high-confidence secrets detected, but scan coverage is incomplete.');
      } else {
        console.error(`[canopy-security] High-confidence secret findings: ${result.findings.length}`);
      }
      for (const finding of result.findings) {
        console.error(`  ${finding.severity.toUpperCase()} ${finding.kind} at ${finding.source || '<input>'}:${finding.index}`);
      }
    }
    for (const issue of result.coverageIssues) {
      console.error(`  COVERAGE ${issue.message}`);
    }
    for (const file of result.oversizedFiles) {
      console.error(`  SKIPPED ${file.path}: ${file.sizeBytes} bytes exceeds --max-file-bytes ${file.maxFileBytes}`);
    }
    for (const error of result.errors) {
      console.error(`  ERROR ${error.path}: ${error.message}`);
    }
  }

  return payload.ok ? 0 : 1;
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(`[canopy-security] Fatal error: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    });
}
