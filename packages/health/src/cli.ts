#!/usr/bin/env node
import { readLocalPackageName } from './dependencies';
import { emitStaticHealthJson } from './static';
import { DeploymentEnvironment, HealthEnvRecord } from './types';

export interface HealthCliOptions {
  appId?: string;
  displayName?: string;
  version?: string;
  rootDir?: string;
  outPaths: string[];
  environment?: DeploymentEnvironment;
  branch?: string;
  commitSha?: string;
  buildTime?: string;
  gitFallback: boolean;
  includeDependencies: boolean;
  pretty: boolean;
  stdout: boolean;
  help?: boolean;
}

const VALID_ENVS = new Set<DeploymentEnvironment>([
  'production',
  'staging',
  'preview',
  'development',
]);

function takeOptionValue(argv: string[], index: number, flag: string): { value: string; nextIndex: number } {
  const value = argv[index + 1];
  if (value === undefined || value.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`);
  }
  return { value, nextIndex: index + 1 };
}

export function parseCliArgs(
  argv: string[],
  env: HealthEnvRecord = typeof process !== 'undefined' ? process.env : {}
): HealthCliOptions {
  const options: HealthCliOptions = {
    appId: env.SUNSHADE_APP_ID || undefined,
    displayName: env.SUNSHADE_DISPLAY_NAME || undefined,
    outPaths: [],
    gitFallback: true,
    includeDependencies: true,
    pretty: true,
    stdout: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      options.help = true;
    } else if (arg === '--app-id') {
      const taken = takeOptionValue(argv, i, arg);
      options.appId = taken.value;
      i = taken.nextIndex;
    } else if (arg === '--display-name') {
      const taken = takeOptionValue(argv, i, arg);
      options.displayName = taken.value;
      i = taken.nextIndex;
    } else if (arg === '--version') {
      const taken = takeOptionValue(argv, i, arg);
      options.version = taken.value;
      i = taken.nextIndex;
    } else if (arg === '--root') {
      const taken = takeOptionValue(argv, i, arg);
      options.rootDir = taken.value;
      i = taken.nextIndex;
    } else if (arg === '--out') {
      const taken = takeOptionValue(argv, i, arg);
      for (const part of taken.value.split(',')) {
        const trimmed = part.trim();
        if (trimmed) options.outPaths.push(trimmed);
      }
      i = taken.nextIndex;
    } else if (arg === '--env') {
      const taken = takeOptionValue(argv, i, arg);
      const normalized = taken.value.trim().toLowerCase() as DeploymentEnvironment;
      if (!VALID_ENVS.has(normalized)) {
        throw new Error(
          `Invalid --env "${taken.value}". Expected one of: production, staging, preview, development.`
        );
      }
      options.environment = normalized;
      i = taken.nextIndex;
    } else if (arg === '--branch') {
      const taken = takeOptionValue(argv, i, arg);
      options.branch = taken.value;
      i = taken.nextIndex;
    } else if (arg === '--sha') {
      const taken = takeOptionValue(argv, i, arg);
      options.commitSha = taken.value;
      i = taken.nextIndex;
    } else if (arg === '--build-time') {
      const taken = takeOptionValue(argv, i, arg);
      options.buildTime = taken.value;
      i = taken.nextIndex;
    } else if (arg === '--no-git') {
      options.gitFallback = false;
    } else if (arg === '--no-deps') {
      options.includeDependencies = false;
    } else if (arg === '--compact') {
      options.pretty = false;
    } else if (arg === '--pretty') {
      options.pretty = true;
    } else if (arg === '--stdout') {
      options.stdout = true;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  return options;
}

export function printHelp(): void {
  console.log(`@digitalcanopy/health static emitter

Usage:
  sunshade-health-emit --app-id <id> --out <path> [options]

Options:
  --app-id <id>           Service identifier (defaults to package.json / pubspec.yaml name)
  --display-name <name>   Human-readable display name (defaults to --app-id)
  --version <ver>         Version override (defaults to package.json / pubspec.yaml)
  --out <path>            Output JSON file path (repeatable or comma-separated)
  --root <dir>            Project root directory (defaults to cwd)
  --env <environment>     production | staging | preview | development
  --branch <branch>       Git branch override
  --sha <commitSha>       Git commit SHA override
  --build-time <iso>      ISO 8601 build timestamp override
  --no-git                Disable local git CLI fallback for SHA/branch
  --no-deps               Omit @digitalcanopy/* dependency manifest
  --compact               Emit minified single-line JSON
  --stdout                Print JSON payload to stdout
  -h, --help              Show this help message`);
}

export async function main(
  argv: string[] = typeof process !== 'undefined' ? process.argv.slice(2) : [],
  env: HealthEnvRecord = typeof process !== 'undefined' ? process.env : {}
): Promise<number> {
  const options = parseCliArgs(argv, env);
  if (options.help) {
    printHelp();
    return 0;
  }

  const rootDir = options.rootDir ?? (typeof process !== 'undefined' ? process.cwd() : '.');
  const appId = options.appId || readLocalPackageName(rootDir);
  if (!appId) {
    throw new Error('Missing --app-id (and could not infer name from package.json or pubspec.yaml).');
  }

  const outPaths = options.outPaths.length > 0 || options.stdout ? options.outPaths : ['api/health.json'];

  const result = emitStaticHealthJson({
    appId,
    displayName: options.displayName || appId,
    version: options.version,
    rootDir,
    env,
    outPaths,
    environment: options.environment,
    branch: options.branch,
    commitSha: options.commitSha,
    buildTime: options.buildTime,
    gitFallback: options.gitFallback,
    includeDependencies: options.includeDependencies,
    pretty: options.pretty,
  });

  if (options.stdout) {
    const rendered = options.pretty
      ? JSON.stringify(result.payload, null, 2)
      : JSON.stringify(result.payload);
    console.log(rendered);
  } else {
    console.log(
      `[canopy-health] Emitted ${appId} health payload (${result.payload.build?.shortSha ?? 'no-sha'}) -> ${result.writtenPaths.join(', ')}`
    );
  }

  return 0;
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(`[canopy-health] Fatal error: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    });
}
