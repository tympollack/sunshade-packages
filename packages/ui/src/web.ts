/**
 * @digitalcanopy/ui/web
 *
 * Pure DOM / React web entry point (zero react-native, nativewind, or solito imports).
 * Safe for Next.js App Router (both Server Components importing helpers like `cn`/`tokens`/`SiteFooter`
 * and Client Components importing interactive primitives with module-level `'use client'` boundaries),
 * Vite, and standard React web apps without RN aliases.
 */

// Shared design tokens, fonts, Tailwind helpers, and utilities
export * from './tokens';
export * from './fonts';
export * from './tailwind';
export * from './hooks';
export * from './utils/cn';

// Web-native primitives (DOM / React Portals / CSS)
export * from './components/SelectableTile/SelectableTile.web';
export * from './components/Modal/ModalShell.web';
export * from './components/Modal/modalManager';
export * from './components/Modal/Modal';
export { Dialog, type DialogProps } from './components/Modal/Modal';
export * from './components/BottomSheet';
export * from './components/Popover';
export * from './components/Tooltip';
export * from './components/Dropdown';
export * from './components/ProgressBar';
export * from './components/Skeleton';
export * from './components/DataTable';
export * from './components/Sparkline';
export * from './components/AppShell';
export * from './components/Avatar';
export * from './components/SiteFooter';
export * from './components/AuthGate';
