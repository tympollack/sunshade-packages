---
"@digitalcanopy/supabase": minor
---

Add server-only `createServiceClient()` helper (and `CreateServiceClientOptions` type) exported from `@digitalcanopy/supabase/server` and the root entrypoint, defaulting `auth.persistSession` and `auth.autoRefreshToken` to `false` so consumer apps no longer need a direct `@supabase/supabase-js` dependency for service-role clients.
