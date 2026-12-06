/**
 * @digitalcanopy/health
 * Canonical types for SunShade ecosystem /api/health telemetry,
 * build provenance metadata, dependency manifests, and static emitters.
 */

export type DeploymentEnvironment = 'production' | 'staging' | 'preview' | 'development';

export type BuildMetadataProvider = 'vercel' | 'custom' | 'local';

export type HealthCheckStatus = 'healthy' | 'degraded' | 'unhealthy';

export type HealthDependencyCheckStatus = 'up' | 'down';

export type HealthEnvRecord = Record<string, string | undefined>;

export interface HealthBuildMetadata {
  commitSha: string | null;
  shortSha: string | null;
  branch: string | null;
  environment: DeploymentEnvironment;
  buildTime: string | null;
  region?: string | null;
  provider?: BuildMetadataProvider;
}

export type PackageDependencyVersionMap = Record<string, string>;

export interface HealthDependenciesTelemetry {
  digitalCanopy: PackageDependencyVersionMap;
  resolvedDigitalCanopy?: PackageDependencyVersionMap;
}

export interface HealthMetrics {
  activeUsers?: number | null;
  activeSockets?: number | null;
  memoryUsageMB?: number | null;
  cpuPercent?: number | null;
  activeMatches?: number | null;
  activePilots?: number | null;
  activeSpectators?: number | null;
  globalPveThreatMultiplier?: number | null;
  avgTickMs?: number | null;
  [key: string]: number | null | undefined;
}

export interface HealthDependencyCheck {
  status: HealthDependencyCheckStatus;
  latencyMs?: number;
  [key: string]: unknown;
}

export interface HealthCheckResponse {
  status: HealthCheckStatus;
  appId: string;
  displayName: string;
  version: string;
  uptime: number;
  deploymentTimestamp: string;
  timestamp: string;
  build?: HealthBuildMetadata;
  dependencies?: HealthDependenciesTelemetry;
  metrics?: HealthMetrics;
  checks?: Record<string, HealthDependencyCheck>;
  [key: string]: unknown;
}

export interface ResolveBuildMetadataOptions {
  env?: HealthEnvRecord;
  host?: string;
  commitSha?: string | null;
  branch?: string | null;
  environment?: DeploymentEnvironment;
  buildTime?: string | null;
  region?: string | null;
  provider?: BuildMetadataProvider;
}

export interface SupabasePingOptions {
  url?: string;
  anonKey?: string;
  timeoutMs?: number;
  env?: HealthEnvRecord;
  fetchImpl?: typeof fetch;
}

export interface SupabasePingResult {
  status: HealthDependencyCheckStatus;
  latencyMs: number;
  configured: boolean;
  statusCode?: number;
  error?: string;
}

export interface HealthHandlerContext {
  request: Request;
  isAuthorized: boolean;
  host?: string;
  env: HealthEnvRecord;
  build: HealthBuildMetadata;
  dependencies: HealthDependenciesTelemetry;
  checks: Record<string, HealthDependencyCheck>;
}

export interface HealthRouteHandlerOptions {
  appId: string;
  displayName: string;
  version?: string;
  rootDir?: string;
  env?: HealthEnvRecord;
  internalToken?: string;
  publicMetrics?: boolean;
  includeSystemMetrics?: boolean;
  includeGatewayCheck?: boolean;
  gatewayCheckName?: string;
  supabase?: boolean | SupabasePingOptions;
  criticalChecks?: string[];
  unhealthyHttpStatus?: number;
  corsOrigin?: string;
  headers?: Record<string, string>;
  now?: () => Date;
  processStartedAtMs?: number;
  getChecks?: (
    ctx: Omit<HealthHandlerContext, 'checks'> & { baseChecks: Record<string, HealthDependencyCheck> }
  ) =>
    | Promise<Record<string, HealthDependencyCheck> | undefined>
    | Record<string, HealthDependencyCheck>
    | undefined;
  getMetrics?: (
    ctx: HealthHandlerContext
  ) => Promise<HealthMetrics | undefined> | HealthMetrics | undefined;
  deriveStatus?: (ctx: HealthHandlerContext) => HealthCheckStatus | undefined;
  getExtraFields?: (
    ctx: HealthHandlerContext & { status: HealthCheckStatus }
  ) => Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined;
}

export interface StaticHealthOptions {
  appId: string;
  displayName?: string;
  version?: string;
  rootDir?: string;
  env?: HealthEnvRecord;
  host?: string;
  commitSha?: string | null;
  branch?: string | null;
  environment?: DeploymentEnvironment;
  buildTime?: string | null;
  region?: string | null;
  provider?: BuildMetadataProvider;
  gitFallback?: boolean;
  includeDependencies?: boolean;
  checks?: Record<string, HealthDependencyCheck>;
  extraFields?: Record<string, unknown>;
  now?: () => Date;
}

export interface EmitStaticHealthOptions extends StaticHealthOptions {
  outPaths: string[];
  pretty?: boolean;
}

export interface EmitStaticHealthResult {
  payload: HealthCheckResponse;
  writtenPaths: string[];
}
