# @digitalcanopy/ui

## 0.7.2

### Patch Changes

- f4e643b: Migrate off `StyleSheet.absoluteFillObject` (removed in react-native 0.87+ types) to explicit position literals in EventsCarousel and ModalShell.native. Version-independent; unblocks consumers taking reanimated 4.9 / react-native 0.87+.

## 0.7.1

### Patch Changes

- df8806c: Account for working horizontal and vertical scroll containers in `sunshade-ui-audit` (`evaluateDomGuardrails`) before flagging outer `overflow: hidden|clip` ancestors as `clipped-control` violations. Controls reachable via scrolling inside an `overflow-hidden` workspace canvas now pass, while controls clipped inside non-scrolling ancestors or inside a scroll container whose own box is clipped by an outer container still fail.

## 0.7.0

### Minor Changes

- 14a3604: Add authenticated session isolation (`storageState`, `extraHTTPHeaders`, `authRoutes`, `publicRoutes`) and route-identity validation (`assertNoRedirect`, `expectedPath`, `waitForSelector` / `--expect-selector`) to `sunshade-ui-audit` and `@digitalcanopy/ui/audit`, including client-side redirect detection after hydration.

### Patch Changes

- 36f4a30: Exclude intentional visually hidden (`sr-only` / `clip: rect(0, 0, 0, 0)` / `clip-path: inset(50%)` 1×1px positioned) accessibility elements from `clipped-scroll-container` findings in `sunshade-ui-audit` while preserving detection of genuinely clipped containers.

## 0.6.0

### Minor Changes

- fd11815: Add platform-scoped subpath exports (`@digitalcanopy/ui/web`, `@digitalcanopy/ui/native`, and `@digitalcanopy/ui/modal-manager`) while keeping the root export (`.`) unchanged for backward compatibility. `@digitalcanopy/ui/web` is marked `'use client';` and excludes all `react-native`, `nativewind`, and `solito` imports so Next.js and pure React web apps can import DOM primitives and modal scroll-locking helpers cleanly.

## 0.5.0

### Minor Changes

- b69c601: Add strictly scoped scrollbar utilities (`.scrollbar-thin`, `.scrollbar-none`, and `scrollbar-thumb-*`, `scrollbar-thumb-hover-*`, `scrollbar-track-*` color helpers) to the Tailwind preset plugin (`tailwind.preset.js` and `src/tailwind/preset.ts`) and export `@digitalcanopy/ui/styles/scrollbar.css` for Tailwind v4 and plain CSS consumers. Activates the scrollbar classes already used by `ModalShell` without global `::-webkit-scrollbar` leakage.

## 0.4.2

### Patch Changes

- 40f3b00: Make Skeleton shimmer colors and SiteFooter visual treatment dynamically themeable through presets, partial theme overrides, and CSS variable references while preserving backward-compatible defaults.
- Updated dependencies [9c34047]
  - @digitalcanopy/supabase@0.2.0

## 0.4.1

### Patch Changes

- 756d4f0: Make Skeleton shimmer colors and SiteFooter visual treatment dynamically themeable through presets, partial theme overrides, and CSS variable references while preserving backward-compatible defaults.

## 0.4.0

### Minor Changes

- eca99c7: Add standardized, responsive `<SiteFooter />` component and `./footer` subpath export.

## 0.3.0

### Minor Changes

- af08f0d: Add lightweight pre-rendered avatar consumption primitives (`useUserAvatar`, `AvatarChip`, and `AvatarLandscape` / `LandscapeBackdrop`) backed by `hub.user_avatar_renders` with in-memory TTL caching, in-flight request deduplication, skeleton shimmers, and zero canvas dependencies.

## 0.2.0

### Minor Changes

- 1980c25: Harden bounded Modal/Dialog, portaled DropdownMenu/Popover/Select (`z-[100]`), paired high-contrast theme variants (`sunshine`, `breezy`, `raincloud`, `sunshade`, `cozy`), add responsive 3-pane `AppShell`, and export the `sunshade-ui-audit` headless Playwright + axe-core CLI bin.

## 0.1.3

### Patch Changes

- Manual patch release for @digitalcanopy/ui

## 0.1.2

### Patch Changes

- Manual patch release for @digitalcanopy/ui

## 0.1.1

### Patch Changes

- Add SelectableTile and ModalShell primitives with decoupled WCAG AA contrast tokens, viewport containment, and cross-platform native/web support.

## 0.1.0

### Minor Changes

- f7109a0: Initial release of decoupled @sunshade design system primitives, design tokens, and shared ecosystem packages.

### Patch Changes

- Updated dependencies [f7109a0]
  - @digitalcanopy/supabase@0.1.0
