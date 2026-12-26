# @digitalcanopy/achievements

Front-end-agnostic universal achievements engine for SunShade experiences.

## Exports
- `@digitalcanopy/achievements` — Complete engine, tracker facade, schemas, and adapters
- `@digitalcanopy/achievements/schemas` — Zod schemas and TypeScript interfaces for definitions, criteria ASTs, telemetry, and unlock payloads
- `@digitalcanopy/achievements/evaluator` — Deterministic, allocation-free-on-idle in-memory progression evaluator
- `@digitalcanopy/achievements/adapters` — Pluggable storage (`MemoryStorageAdapter`, `LocalStorageAdapter`) and offline-first sync (`BatchHttpSyncAdapter`, `createSupabaseUnlockTransport`)

## Scripts
```bash
npm run build --workspace=@digitalcanopy/achievements
npm run typecheck --workspace=@digitalcanopy/achievements
npm run test --workspace=@digitalcanopy/achievements
```
