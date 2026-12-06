import {
  BuildMetadataProvider,
  DeploymentEnvironment,
  HealthBuildMetadata,
  HealthEnvRecord,
  ResolveBuildMetadataOptions,
} from './types';

function readNonEmpty(value?: string | null): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeIsoTimestamp(raw?: string | null): string | null {
  const value = readNonEmpty(raw);
  if (!value) return null;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

function normalizeExplicitEnvironment(raw?: string | null): DeploymentEnvironment | null {
  const value = readNonEmpty(raw)?.toLowerCase();
  if (!value) return null;
  if (value === 'production' || value === 'prod') return 'production';
  if (value === 'staging' || value === 'stag') return 'staging';
  if (value === 'preview') return 'preview';
  if (value === 'development' || value === 'dev') return 'development';
  return null;
}

function isStagingSignal(branch: string | null, host?: string): boolean {
  const normalizedBranch = (branch || '').trim().toLowerCase();
  const normalizedHost = (host || '').trim().toLowerCase();
  return (
    normalizedBranch === 'staging' ||
    normalizedHost.includes('-stag') ||
    normalizedHost.includes('staging')
  );
}

/**
 * Resolves the normalized SunShade deployment environment from explicit overrides,
 * Vercel/CI environment variables, branch name, and request host.
 */
export function resolveDeploymentEnvironment(
  env: HealthEnvRecord = typeof process !== 'undefined' ? process.env : {},
  branch: string | null = null,
  host?: string,
  explicitEnvironment?: DeploymentEnvironment
): DeploymentEnvironment {
  if (explicitEnvironment) {
    return explicitEnvironment;
  }

  const explicit = normalizeExplicitEnvironment(
    env.NEXT_PUBLIC_ENVIRONMENT || env.DEPLOYMENT_ENV || env.APP_ENV
  );
  if (explicit) {
    return explicit;
  }

  const vercelEnv = readNonEmpty(env.VERCEL_ENV)?.toLowerCase();
  if (vercelEnv === 'production') {
    return 'production';
  }
  if (vercelEnv === 'preview') {
    return isStagingSignal(branch, host) ? 'staging' : 'preview';
  }

  if (isStagingSignal(branch, host)) {
    return 'staging';
  }

  if (readNonEmpty(env.NODE_ENV)?.toLowerCase() === 'production') {
    return 'production';
  }

  return 'development';
}

/**
 * Resolves the deployment start timestamp in epoch milliseconds from
 * NEXT_PUBLIC_BUILD_TIME or BUILD_TIME, falling back to process start time.
 */
export function resolveDeploymentTimestampMs(
  env: HealthEnvRecord = typeof process !== 'undefined' ? process.env : {},
  fallbackMs: number = Date.now()
): number {
  const raw = readNonEmpty(env.NEXT_PUBLIC_BUILD_TIME) || readNonEmpty(env.BUILD_TIME);
  if (raw) {
    const parsed = new Date(raw).getTime();
    if (!Number.isNaN(parsed)) {
      return parsed;
    }
  }
  return fallbackMs;
}

function isOptionsObject(
  input: HealthEnvRecord | ResolveBuildMetadataOptions | undefined,
  hostArg?: string
): input is ResolveBuildMetadataOptions {
  if (!input || hostArg !== undefined) return false;
  if (typeof process !== 'undefined' && input === process.env) return false;
  const candidate = input as ResolveBuildMetadataOptions;
  return (
    typeof candidate.env === 'object' ||
    candidate.commitSha !== undefined ||
    candidate.branch !== undefined ||
    candidate.environment !== undefined ||
    candidate.buildTime !== undefined ||
    candidate.region !== undefined ||
    candidate.provider !== undefined ||
    candidate.host !== undefined
  );
}

/**
 * Resolves standardized build SHA, branch, environment, and timestamp telemetry
 * from Vercel/CI/custom runtime environment variables or explicit overrides.
 */
export function resolveBuildMetadata(env?: HealthEnvRecord, host?: string): HealthBuildMetadata;
export function resolveBuildMetadata(options?: ResolveBuildMetadataOptions): HealthBuildMetadata;
export function resolveBuildMetadata(
  envOrOptions?: HealthEnvRecord | ResolveBuildMetadataOptions,
  hostArg?: string
): HealthBuildMetadata {
  const defaultEnv: HealthEnvRecord = typeof process !== 'undefined' ? process.env : {};
  const options: ResolveBuildMetadataOptions = isOptionsObject(envOrOptions, hostArg)
    ? envOrOptions
    : { env: envOrOptions ?? defaultEnv, host: hostArg };

  const env = options.env ?? defaultEnv;
  const host = options.host;

  const commitSha =
    options.commitSha !== undefined
      ? readNonEmpty(options.commitSha)
      : readNonEmpty(
          env.VERCEL_GIT_COMMIT_SHA ||
            env.NEXT_PUBLIC_GIT_COMMIT_SHA ||
            env.GIT_COMMIT_SHA ||
            env.COMMIT_SHA ||
            env.GITHUB_SHA ||
            env.CF_PAGES_COMMIT_SHA
        );

  const shortSha = commitSha ? commitSha.slice(0, 7) : null;

  const branch =
    options.branch !== undefined
      ? readNonEmpty(options.branch)
      : readNonEmpty(
          env.VERCEL_GIT_COMMIT_REF ||
            env.NEXT_PUBLIC_GIT_BRANCH ||
            env.GIT_BRANCH ||
            env.GITHUB_HEAD_REF ||
            env.GITHUB_REF_NAME ||
            env.CF_PAGES_BRANCH
        );

  const environment = resolveDeploymentEnvironment(env, branch, host, options.environment);

  const buildTime =
    options.buildTime !== undefined
      ? normalizeIsoTimestamp(options.buildTime)
      : normalizeIsoTimestamp(
          env.NEXT_PUBLIC_BUILD_TIME || env.BUILD_TIME || env.VERCEL_GIT_COMMIT_DATE
        );

  const region =
    options.region !== undefined
      ? readNonEmpty(options.region)
      : readNonEmpty(env.VERCEL_REGION);

  const provider: BuildMetadataProvider =
    options.provider ??
    (env.VERCEL === '1' || readNonEmpty(env.VERCEL_ENV)
      ? 'vercel'
      : commitSha || branch
      ? 'custom'
      : 'local');

  return {
    commitSha,
    shortSha,
    branch,
    environment,
    buildTime,
    region,
    provider,
  };
}
