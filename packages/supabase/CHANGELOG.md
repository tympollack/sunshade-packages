# @digitalcanopy/supabase

## 0.2.0

### Minor Changes

- 9c34047: Harden `@digitalcanopy/supabase` SSR & browser cookie adapters to automatically expire orphaned `sb-*-auth-token.*` chunks across `.sunshade.icu` and host-only scopes, emit structured telemetry when `sb-*` auth payloads exceed 4 KB / single-chunk ceilings, and export `@digitalcanopy/supabase/testing` (`assertSunshadeCookieBudget`).

## 0.1.0

### Minor Changes

- f7109a0: Initial release of decoupled @sunshade design system primitives, design tokens, and shared ecosystem packages.
