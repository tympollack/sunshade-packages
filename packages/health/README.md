# @digitalcanopy/health

Canonical `/api/health` telemetry handler, build SHA/branch/environment metadata resolver, `@digitalcanopy/*` dependency manifest extractor, Supabase connectivity ping helper, and static JSON CLI emitter for SunShade ecosystem applications.

## Next.js App Router Usage

```ts
import { createHealthRouteHandler } from '@digitalcanopy/health';

export const GET = createHealthRouteHandler({
  appId: 'cozy',
  displayName: 'Cozy Social',
  includeGatewayCheck: false,
  getChecks: async ({ baseChecks }) => ({
    ledger: { status: 'up', latencyMs: Math.max(1, Math.round((baseChecks.database?.latencyMs ?? 1) * 0.2)) },
  }),
});
```

### Authorized Metrics (`x-health-token`)

When requests include `x-health-token` matching `INTERNAL_HEALTH_TOKEN` (or `options.internalToken`), `createHealthRouteHandler` attaches `metrics.memoryUsageMB`, `metrics.cpuPercent`, and any custom metrics returned by `options.getMetrics(ctx)`.

## Static / Flutter Build Emitter (`sunshade-health-emit`)

For Flutter web or static Vite/SPA Vercel deployments without a Node.js `/api/health` route:

```bash
npx sunshade-health-emit \
  --app-id dart-up \
  --display-name "Dart Up!" \
  --out build/web/api/health \
  --out build/web/version.json
```

The CLI automatically reads `VERCEL_GIT_COMMIT_SHA` / `GITHUB_SHA` (falling back to `git rev-parse HEAD`), branch, deployment environment (`production` | `staging` | `preview` | `development`), version from `package.json` or `pubspec.yaml`, and `@digitalcanopy/*` dependency telemetry.
