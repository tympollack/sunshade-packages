# @digitalcanopy/health

## 0.2.1

### Patch Changes

- 596fb90: Support ancestor workspace `package-lock.json` and hoisted `node_modules/@digitalcanopy/*/package.json` version resolution for monorepo apps.

## 0.2.0

### Minor Changes

- c05d64a: Scaffold `@digitalcanopy/health` with canonical `/api/health` route handler (`createHealthRouteHandler`), build SHA/branch/environment metadata resolver, `@digitalcanopy/*` dependency manifest extractor, Supabase connectivity ping helper, and static JSON CLI emitter (`sunshade-health-emit`).
