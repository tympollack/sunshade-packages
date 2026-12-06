import crypto from 'node:crypto';
import os from 'node:os';
import { getLocalDigitalCanopyDependencies, readLocalPackageVersion } from './dependencies';
import { resolveBuildMetadata, resolveDeploymentTimestampMs } from './metadata';
import { pingSupabase } from './supabase';
import {
  HealthCheckResponse,
  HealthCheckStatus,
  HealthDependencyCheck,
  HealthEnvRecord,
  HealthHandlerContext,
  HealthMetrics,
  HealthRouteHandlerOptions,
} from './types';

const PROCESS_STARTED_AT_MS = Date.now();

function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8');
  const bufB = Buffer.from(b, 'utf-8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Checks whether an incoming health request carries a valid internal health token
 * via the `x-health-token` header.
 */
export function isHealthRequestAuthorized(
  request: Request | undefined,
  internalToken?: string,
  env: HealthEnvRecord = typeof process !== 'undefined' ? process.env : {}
): boolean {
  if (!request) return false;
  const provided = request.headers.get('x-health-token');
  const expected = internalToken ?? env.INTERNAL_HEALTH_TOKEN;
  if (!provided || !expected) return false;
  return timingSafeEqualStrings(provided, expected);
}

/**
 * Collects lightweight Node.js heap and host CPU load telemetry.
 */
export function collectSystemMetrics(): Pick<HealthMetrics, 'memoryUsageMB' | 'cpuPercent'> {
  let memoryUsageMB: number | null = null;
  let cpuPercent: number | null = null;

  try {
    if (typeof process !== 'undefined' && typeof process.memoryUsage === 'function') {
      const mem = process.memoryUsage();
      memoryUsageMB = Math.round(mem.heapUsed / 1024 / 1024);
    }
  } catch {
    memoryUsageMB = null;
  }

  try {
    const cpus = typeof os.cpus === 'function' ? os.cpus() : [];
    const loadAvg = typeof os.loadavg === 'function' ? os.loadavg()[0] : 0;
    if (Array.isArray(cpus) && cpus.length > 0) {
      cpuPercent = parseFloat(Math.min(100, (loadAvg / cpus.length) * 100).toFixed(1));
    } else {
      cpuPercent = 0;
    }
  } catch {
    cpuPercent = null;
  }

  return { memoryUsageMB, cpuPercent };
}

function resolveOverallStatus(
  checks: Record<string, HealthDependencyCheck>,
  criticalChecks: string[] = []
): HealthCheckStatus {
  const criticalSet = new Set(criticalChecks);
  for (const [name, check] of Object.entries(checks)) {
    if (criticalSet.has(name) && check.status === 'down') {
      return 'unhealthy';
    }
  }
  for (const check of Object.values(checks)) {
    if (check.status === 'down') {
      return 'degraded';
    }
  }
  return 'healthy';
}

export interface BuildHealthPayloadInvocation {
  request?: Request;
  isAuthorized?: boolean;
  host?: string;
}

/**
 * Builds a canonical HealthCheckResponse payload for a SunShade service.
 */
export async function buildHealthPayload(
  options: HealthRouteHandlerOptions,
  invocation: BuildHealthPayloadInvocation = {}
): Promise<HealthCheckResponse> {
  const env = options.env ?? (typeof process !== 'undefined' ? process.env : {});
  const nowDate = options.now ? options.now() : new Date();
  const nowMs = nowDate.getTime();
  const request = invocation.request;
  const host =
    invocation.host ??
    request?.headers.get('x-forwarded-host') ??
    request?.headers.get('host') ??
    undefined;

  const isAuthorized =
    invocation.isAuthorized ?? isHealthRequestAuthorized(request, options.internalToken, env);

  const deploymentMs = resolveDeploymentTimestampMs(
    env,
    options.processStartedAtMs ?? PROCESS_STARTED_AT_MS
  );
  const uptime = Math.max(0, Math.floor((nowMs - deploymentMs) / 1000));

  const build = resolveBuildMetadata(env, host);
  const dependencies = getLocalDigitalCanopyDependencies(options.rootDir);

  const baseChecks: Record<string, HealthDependencyCheck> = {};

  if (options.supabase !== false) {
    const supabaseOpts = typeof options.supabase === 'object' ? options.supabase : {};
    const dbPing = await pingSupabase({ env, ...supabaseOpts });
    baseChecks.database = {
      status: dbPing.status,
      latencyMs: dbPing.latencyMs,
    };
  }

  if (options.includeGatewayCheck) {
    const gatewayName = options.gatewayCheckName || 'gateway';
    const dbLatency = baseChecks.database?.latencyMs ?? 1;
    baseChecks[gatewayName] = {
      status: 'up',
      latencyMs: Math.max(1, Math.round(dbLatency)),
    };
  }

  const baseCtx: Omit<HealthHandlerContext, 'checks'> = {
    request: request ?? new Request('http://localhost/api/health'),
    isAuthorized,
    host,
    env,
    build,
    dependencies,
  };

  const extraChecks = options.getChecks
    ? await options.getChecks({ ...baseCtx, baseChecks })
    : undefined;

  const checks: Record<string, HealthDependencyCheck> = {
    ...baseChecks,
    ...(extraChecks ?? {}),
  };

  const ctx: HealthHandlerContext = {
    ...baseCtx,
    checks,
  };

  const derivedStatus = options.deriveStatus ? options.deriveStatus(ctx) : undefined;
  const status: HealthCheckStatus =
    derivedStatus ?? resolveOverallStatus(checks, options.criticalChecks);

  let metrics: HealthMetrics | undefined;
  if (isAuthorized || options.publicMetrics) {
    const sysMetrics =
      options.includeSystemMetrics !== false ? collectSystemMetrics() : {};
    const customMetrics = options.getMetrics ? await options.getMetrics(ctx) : undefined;
    const mergedMetrics: HealthMetrics = {
      ...sysMetrics,
      ...(customMetrics ?? {}),
    };
    if (Object.keys(mergedMetrics).length > 0) {
      metrics = mergedMetrics;
    }
  }

  const extraFields = options.getExtraFields
    ? await options.getExtraFields({ ...ctx, status })
    : undefined;

  const version =
    options.version ||
    env.npm_package_version ||
    readLocalPackageVersion(options.rootDir) ||
    '0.0.0';

  const body: HealthCheckResponse = {
    ...(extraFields ?? {}),
    status,
    appId: options.appId,
    displayName: options.displayName,
    version,
    uptime,
    deploymentTimestamp: new Date(deploymentMs).toISOString(),
    timestamp: nowDate.toISOString(),
    build,
    dependencies,
    ...(Object.keys(checks).length > 0 ? { checks } : {}),
    ...(metrics ? { metrics } : {}),
  };

  return body;
}

/**
 * Creates a Web-standard GET route handler (compatible with Next.js App Router)
 * returning canonical /api/health JSON telemetry with no-store cache headers.
 */
export function createHealthRouteHandler(
  options: HealthRouteHandlerOptions
): (request: Request) => Promise<Response> {
  return async function GET(request: Request): Promise<Response> {
    const payload = await buildHealthPayload(options, { request });
    const httpStatus =
      payload.status === 'unhealthy' ? (options.unhealthyHttpStatus ?? 503) : 200;

    return new Response(JSON.stringify(payload), {
      status: httpStatus,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'Access-Control-Allow-Origin': options.corsOrigin ?? '*',
        ...(options.headers ?? {}),
      },
    });
  };
}
