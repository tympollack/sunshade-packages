/**
 * @digitalcanopy/health
 * Canonical /api/health route handler, build SHA/environment metadata resolver,
 * @digitalcanopy/* dependency manifest extractor, Supabase ping helper,
 * and static JSON emitter for SunShade ecosystem applications.
 */

export {
  buildHealthPayload,
  collectSystemMetrics,
  createHealthRouteHandler,
  isHealthRequestAuthorized,
} from './handler';

export {
  normalizeIsoTimestamp,
  resolveBuildMetadata,
  resolveDeploymentEnvironment,
  resolveDeploymentTimestampMs,
} from './metadata';

export {
  extractDigitalCanopyDependencies,
  getLocalDigitalCanopyDependencies,
  readLocalPackageName,
  readLocalPackageVersion,
  resetLocalDependencyCacheForTesting,
} from './dependencies';

export { pingSupabase } from './supabase';

export { buildStaticHealthPayload, emitStaticHealthJson } from './static';

export type {
  BuildMetadataProvider,
  DeploymentEnvironment,
  EmitStaticHealthOptions,
  EmitStaticHealthResult,
  HealthBuildMetadata,
  HealthCheckResponse,
  HealthCheckStatus,
  HealthDependenciesTelemetry,
  HealthDependencyCheck,
  HealthDependencyCheckStatus,
  HealthEnvRecord,
  HealthHandlerContext,
  HealthMetrics,
  HealthRouteHandlerOptions,
  PackageDependencyVersionMap,
  ResolveBuildMetadataOptions,
  StaticHealthOptions,
  SupabasePingOptions,
  SupabasePingResult,
} from './types';
