import type { BrowserContextOptions } from 'playwright';

export interface ViewportSpec {
  name: string;
  width: number;
  height: number;
}

export interface RouteSpec {
  /** Route path (e.g. "/groups") or absolute URL. */
  path: string;
  /** Optional explicit expected final pathname (defaults to `path` when redirect checks are enabled). */
  expectedPath?: string;
  /** Whether to run this route in the authenticated browser context. */
  auth?: boolean;
  /** Fail if navigation redirects to a different origin or pathname. Defaults to true when `auth` is true. */
  assertNoRedirect?: boolean;
  /** Optional CSS selector that must be visible before running audit checks. */
  waitForSelector?: string;
}

export type RouteTarget = string | RouteSpec;

export interface RouteValidationOptions {
  /** Fail if navigation redirects to a different origin or pathname. */
  assertNoRedirect?: boolean;
  /** Optional explicit expected final pathname (e.g. "/groups"). */
  expectedPath?: string;
  /** Optional CSS selector that must be visible before running audit checks. */
  waitForSelector?: string;
  /** Indicates whether the page was loaded in an authenticated context. */
  authenticated?: boolean;
}

export type AuditCheckCategory =
  | 'axe-contrast-a11y'
  | 'horizontal-overflow'
  | 'clipped-control'
  | 'small-tap-target'
  | 'overlapping-controls'
  | 'missing-mobile-nav'
  | 'unexpected-text-wrap'
  | 'overwide-prose'
  | 'clipped-scroll-container'
  | 'broken-image';

export interface AuditViolation {
  category: AuditCheckCategory;
  severity: 'error' | 'warning';
  selector: string;
  message: string;
  details?: string;
}

export interface RouteViewportReport {
  route: string;
  url: string;
  finalUrl?: string;
  authenticated?: boolean;
  viewport: ViewportSpec;
  passed: boolean;
  durationMs: number;
  violations: AuditViolation[];
  error?: string;
}

export interface AuditReport {
  baseUrl: string;
  routes: string[];
  viewports: ViewportSpec[];
  passed: boolean;
  totalViolations: number;
  durationMs: number;
  results: RouteViewportReport[];
}

export interface AuditOptions {
  url: string;
  routes: RouteTarget[];
  viewports: ViewportSpec[];
  json?: boolean;
  timeoutMs?: number;
  executablePath?: string;
  failOnWarnings?: boolean;
  /** Playwright storageState JSON file path or object for authenticated contexts. */
  storageState?: BrowserContextOptions['storageState'];
  /** Optional HTTP headers applied only to authenticated contexts. */
  extraHTTPHeaders?: Record<string, string>;
  /** Routes that run in an unauthenticated context even when auth credentials are provided. */
  publicRoutes?: string[];
  /** Routes that explicitly require the authenticated context (all others run unauthenticated when set). */
  authRoutes?: string[];
  /** Global redirect check: fail if any route's final origin/path differs from expected. */
  assertNoRedirect?: boolean;
  /** Map of route path to CSS selector that must be visible before auditing. */
  waitForSelectors?: Record<string, string>;
}
