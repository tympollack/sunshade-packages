---
"@digitalcanopy/ui": minor
---

Add platform-scoped subpath exports (`@digitalcanopy/ui/web`, `@digitalcanopy/ui/native`, and `@digitalcanopy/ui/modal-manager`) while keeping the root export (`.`) unchanged for backward compatibility. `@digitalcanopy/ui/web` is marked `'use client';` and excludes all `react-native`, `nativewind`, and `solito` imports so Next.js and pure React web apps can import DOM primitives and modal scroll-locking helpers cleanly.
