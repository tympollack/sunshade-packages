import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { getLocalDigitalCanopyDependencies, readLocalPackageVersion } from './dependencies';
import { resolveBuildMetadata, resolveDeploymentEnvironment } from './metadata';
import {
  EmitStaticHealthOptions,
  EmitStaticHealthResult,
  HealthCheckResponse,
  StaticHealthOptions,
} from './types';

function readGitOutput(args: string[], cwd: string): string | null {
  try {
    const out = execFileSync('git', args, {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return out.length > 0 ? out : null;
  } catch {
    return null;
  }
}

/**
 * Builds a canonical HealthCheckResponse JSON payload for static/Flutter builds
 * where there is no runtime Node.js server handling /api/health.
 */
export function buildStaticHealthPayload(options: StaticHealthOptions): HealthCheckResponse {
  const cwd = typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '.';
  const rootDir = options.rootDir ?? cwd;
  const env = options.env ?? (typeof process !== 'undefined' ? process.env : {});
  const nowDate = options.now ? options.now() : new Date();
  const nowIso = nowDate.toISOString();

  const resolvedBuild = resolveBuildMetadata({
    env,
    host: options.host,
    commitSha: options.commitSha,
    branch: options.branch,
    environment: options.environment,
    buildTime: options.buildTime,
    region: options.region,
    provider: options.provider,
  });

  const { buildTime, region } = resolvedBuild;
  let { commitSha, shortSha, branch, environment, provider } = resolvedBuild;

  if (options.gitFallback !== false) {
    if (!commitSha) {
      commitSha = readGitOutput(['rev-parse', 'HEAD'], rootDir);
      shortSha = commitSha ? commitSha.slice(0, 7) : null;
    }
    if (!branch) {
      const gitBranch = readGitOutput(['rev-parse', '--abbrev-ref', 'HEAD'], rootDir);
      branch = gitBranch && gitBranch !== 'HEAD' ? gitBranch : null;
    }
    if (!options.environment) {
      environment = resolveDeploymentEnvironment(env, branch, options.host);
    }
    if (!options.provider && provider === 'local' && (commitSha || branch)) {
      provider = 'custom';
    }
  }

  const effectiveBuildTime = buildTime ?? nowIso;

  const version =
    options.version ||
    readLocalPackageVersion(rootDir) ||
    env.npm_package_version ||
    '0.0.0';

  const dependencies =
    options.includeDependencies !== false
      ? getLocalDigitalCanopyDependencies(rootDir)
      : undefined;

  return {
    ...(options.extraFields ?? {}),
    status: 'healthy',
    appId: options.appId,
    displayName: options.displayName || options.appId,
    version,
    uptime: 0,
    deploymentTimestamp: effectiveBuildTime,
    timestamp: nowIso,
    build: {
      commitSha,
      shortSha,
      branch,
      environment,
      buildTime: effectiveBuildTime,
      region: region ?? null,
      provider,
    },
    ...(dependencies ? { dependencies } : {}),
    ...(options.checks ? { checks: options.checks } : {}),
  };
}

/**
 * Generates and writes static HealthCheckResponse JSON files to one or more
 * output paths (e.g. `dist/api/health` and `dist/version.json`).
 */
export function emitStaticHealthJson(options: EmitStaticHealthOptions): EmitStaticHealthResult {
  const payload = buildStaticHealthPayload(options);
  const json = options.pretty === false ? JSON.stringify(payload) : `${JSON.stringify(payload, null, 2)}\n`;
  const writtenPaths: string[] = [];

  for (const outPath of options.outPaths) {
    const resolved = path.resolve(outPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, json, 'utf-8');
    writtenPaths.push(resolved);
  }

  return { payload, writtenPaths };
}
