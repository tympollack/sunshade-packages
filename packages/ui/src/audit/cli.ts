#!/usr/bin/env node
import type { AuditOptions, ViewportSpec } from './types';
import { runAudit, formatAuditReport } from './runner';

export const DEFAULT_VIEWPORTS = 'mobile:375x667,desktop:1280x800';

export function parseViewports(raw: string): ViewportSpec[] {
  const specs = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [maybeName, maybeDims] = entry.includes(':') ? entry.split(':') : [entry, entry];
      const match = /^(\d+)x(\d+)$/i.exec(maybeDims.trim());
      if (!match) {
        throw new Error(`Invalid viewport spec "${entry}". Expected format name:WIDTHxHEIGHT (e.g. mobile:375x667).`);
      }
      const width = Number(match[1]);
      const height = Number(match[2]);
      return {
        name: entry.includes(':') ? maybeName.trim() : `${width}x${height}`,
        width,
        height,
      };
    });

  if (specs.length === 0) {
    throw new Error('At least one viewport must be specified (e.g. mobile:375x667,desktop:1280x800).');
  }

  return specs;
}

export function parseRouteList(raw: string): string[] {
  return raw
    .split(',')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => (r.startsWith('/') || r.startsWith('http://') || r.startsWith('https://') ? r : `/${r}`));
}

function normalizeRouteKeyForMatch(route: string): string {
  const trimmed = route.trim();
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const parsed = new URL(trimmed);
      const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
      return `${parsed.origin}${pathname}${parsed.search}`;
    } catch {
      return trimmed;
    }
  }
  const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const queryIndex = withSlash.indexOf('?');
  const hashIndex = withSlash.indexOf('#');
  let splitIndex = -1;
  if (queryIndex !== -1 && hashIndex !== -1) {
    splitIndex = Math.min(queryIndex, hashIndex);
  } else {
    splitIndex = queryIndex !== -1 ? queryIndex : hashIndex;
  }
  const rawPathname = splitIndex !== -1 ? withSlash.slice(0, splitIndex) : withSlash;
  const suffix = splitIndex !== -1 ? withSlash.slice(splitIndex) : '';
  const pathname = rawPathname.replace(/\/+$/, '') || '/';
  return `${pathname}${suffix}`;
}

function parseExpectSelectorEntry(entry: string, knownRoutes: string[]): [string, string] {
  const candidates: Array<{ prefix: string; canonicalRoute: string }> = [];
  for (const route of knownRoutes) {
    candidates.push({ prefix: route, canonicalRoute: route });
    const normalized = normalizeRouteKeyForMatch(route);
    if (normalized !== route) {
      candidates.push({ prefix: normalized, canonicalRoute: route });
    }
    if (route.startsWith('/') && !route.startsWith('http://') && !route.startsWith('https://')) {
      const withoutSlash = route.slice(1);
      if (withoutSlash) {
        candidates.push({ prefix: withoutSlash, canonicalRoute: route });
      }
    }
  }
  // Prefer the longest matching route prefix so `/search?q=tea` beats `/search`.
  candidates.sort((a, b) => b.prefix.length - a.prefix.length);

  for (const { prefix, canonicalRoute } of candidates) {
    if (entry.startsWith(`${prefix}=`)) {
      const selector = entry.slice(prefix.length + 1).trim();
      if (!selector) {
        throw new Error(
          `Invalid --expect-selector entry "${entry}". Both route and selector are required.`
        );
      }
      return [canonicalRoute, selector];
    }
  }

  throw new Error(
    `Invalid --expect-selector entry "${entry}". Expected FORMAT ROUTE=CSS_SELECTOR where ROUTE matches a configured --routes entry.`
  );
}

function parseHeaderEntry(entry: string): [string, string] {
  const colonIndex = entry.indexOf(':');
  if (colonIndex <= 0) {
    throw new Error(`Invalid --header entry. Expected format "Header-Name: Value".`);
  }
  const name = entry.slice(0, colonIndex).trim();
  const value = entry.slice(colonIndex + 1).trim();
  if (!name) {
    throw new Error(`Invalid --header entry. Header name must not be empty.`);
  }
  return [name, value];
}

export function parseCliArgs(
  argv: string[],
  env: Record<string, string | undefined> = process.env
): AuditOptions & { help?: boolean } {
  let url = env.SUNSHADE_AUDIT_URL || 'http://localhost:3000';
  let routesRaw = env.SUNSHADE_AUDIT_ROUTES || '/';
  let viewportsRaw = env.SUNSHADE_AUDIT_VIEWPORTS || DEFAULT_VIEWPORTS;
  let json = env.SUNSHADE_AUDIT_JSON === '1' || env.SUNSHADE_AUDIT_JSON === 'true';
  let timeoutMs = env.SUNSHADE_AUDIT_TIMEOUT ? Number(env.SUNSHADE_AUDIT_TIMEOUT) : 15000;
  let executablePath = env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
  let storageState = env.SUNSHADE_AUDIT_STORAGE_STATE || undefined;
  let authRoutesRaw = env.SUNSHADE_AUDIT_AUTH_ROUTES || '';
  let publicRoutesRaw = env.SUNSHADE_AUDIT_PUBLIC_ROUTES || '';
  let assertNoRedirect =
    env.SUNSHADE_AUDIT_ASSERT_NO_REDIRECT === '1' ||
    env.SUNSHADE_AUDIT_ASSERT_NO_REDIRECT === 'true';
  const rawSelectorEntries: string[] = [];
  const waitForSelectors: Record<string, string> = {};
  const extraHTTPHeaders: Record<string, string> = {};
  let help = false;

  if (env.SUNSHADE_AUDIT_EXPECT_SELECTORS) {
    for (const entry of env.SUNSHADE_AUDIT_EXPECT_SELECTORS.split(';')) {
      const trimmed = entry.trim();
      if (!trimmed) continue;
      rawSelectorEntries.push(trimmed);
    }
  }

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--assert-no-redirect') {
      assertNoRedirect = true;
    } else if (arg.startsWith('--url=')) {
      url = arg.slice('--url='.length);
    } else if (arg === '--url' && argv[i + 1]) {
      url = argv[++i];
    } else if (arg.startsWith('--routes=')) {
      routesRaw = arg.slice('--routes='.length);
    } else if (arg === '--routes' && argv[i + 1]) {
      routesRaw = argv[++i];
    } else if (arg.startsWith('--viewports=')) {
      viewportsRaw = arg.slice('--viewports='.length);
    } else if (arg === '--viewports' && argv[i + 1]) {
      viewportsRaw = argv[++i];
    } else if (arg.startsWith('--timeout=')) {
      timeoutMs = Number(arg.slice('--timeout='.length));
    } else if (arg === '--timeout' && argv[i + 1]) {
      timeoutMs = Number(argv[++i]);
    } else if (arg.startsWith('--executable-path=')) {
      executablePath = arg.slice('--executable-path='.length);
    } else if (arg === '--executable-path' && argv[i + 1]) {
      executablePath = argv[++i];
    } else if (arg.startsWith('--storage-state=')) {
      storageState = arg.slice('--storage-state='.length) || undefined;
    } else if (arg === '--storage-state' && argv[i + 1]) {
      storageState = argv[++i];
    } else if (arg.startsWith('--auth-routes=')) {
      authRoutesRaw = arg.slice('--auth-routes='.length);
    } else if (arg === '--auth-routes' && argv[i + 1]) {
      authRoutesRaw = argv[++i];
    } else if (arg.startsWith('--public-routes=')) {
      publicRoutesRaw = arg.slice('--public-routes='.length);
    } else if (arg === '--public-routes' && argv[i + 1]) {
      publicRoutesRaw = argv[++i];
    } else if (arg.startsWith('--expect-selector=')) {
      rawSelectorEntries.push(arg.slice('--expect-selector='.length));
    } else if (arg === '--expect-selector' && argv[i + 1]) {
      rawSelectorEntries.push(argv[++i]);
    } else if (arg.startsWith('--header=')) {
      const [name, value] = parseHeaderEntry(arg.slice('--header='.length));
      extraHTTPHeaders[name] = value;
    } else if (arg === '--header' && argv[i + 1]) {
      const [name, value] = parseHeaderEntry(argv[++i]);
      extraHTTPHeaders[name] = value;
    }
  }

  const routes = parseRouteList(routesRaw);

  if (routes.length === 0) {
    throw new Error('At least one route must be specified (e.g. / or /,/dashboard).');
  }

  for (const entry of rawSelectorEntries) {
    const [route, selector] = parseExpectSelectorEntry(entry, routes);
    waitForSelectors[route] = selector;
  }

  const authRoutes = authRoutesRaw ? parseRouteList(authRoutesRaw) : undefined;
  const publicRoutes = publicRoutesRaw ? parseRouteList(publicRoutesRaw) : undefined;

  return {
    url: url.replace(/\/+$/, ''),
    routes,
    viewports: parseViewports(viewportsRaw),
    json,
    timeoutMs: Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 15000,
    executablePath,
    storageState,
    authRoutes: authRoutes && authRoutes.length > 0 ? authRoutes : undefined,
    publicRoutes: publicRoutes && publicRoutes.length > 0 ? publicRoutes : undefined,
    assertNoRedirect: assertNoRedirect || undefined,
    waitForSelectors: Object.keys(waitForSelectors).length > 0 ? waitForSelectors : undefined,
    extraHTTPHeaders: Object.keys(extraHTTPHeaders).length > 0 ? extraHTTPHeaders : undefined,
    help,
  };
}

function printHelp(): void {
  console.log(`sunshade-ui-audit - Headless UI Layout & Accessibility Audit CLI

Usage:
  sunshade-ui-audit [options]

Options:
  --url <url>                 Base URL to audit (default: http://localhost:3000, env: SUNSHADE_AUDIT_URL)
  --routes <r1,r2>            Comma-separated routes (default: /, env: SUNSHADE_AUDIT_ROUTES)
  --viewports <specs>         Viewport list (default: ${DEFAULT_VIEWPORTS}, env: SUNSHADE_AUDIT_VIEWPORTS)
  --storage-state <path>      Playwright storageState JSON for authenticated contexts (env: SUNSHADE_AUDIT_STORAGE_STATE)
  --auth-routes <r1,r2>       Comma-separated routes requiring auth context (env: SUNSHADE_AUDIT_AUTH_ROUTES)
  --public-routes <r1,r2>     Comma-separated routes forced unauthenticated (env: SUNSHADE_AUDIT_PUBLIC_ROUTES)
  --assert-no-redirect        Fail if any route redirects to a different origin/path (env: SUNSHADE_AUDIT_ASSERT_NO_REDIRECT)
  --expect-selector <r=sel>   Repeatable route landmark selector check (env: SUNSHADE_AUDIT_EXPECT_SELECTORS, ';'-separated)
  --header <Name: Value>      Repeatable HTTP header applied only to authenticated contexts
  --timeout <ms>              Navigation timeout in ms (default: 15000)
  --executable-path <path>    Optional Chromium executable path (env: PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH)
  --json                      Emit structured JSON audit report
  -h, --help                  Show help message`);
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<number> {
  const options = parseCliArgs(argv);
  if (options.help) {
    printHelp();
    return 0;
  }

  const report = await runAudit(options);
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(formatAuditReport(report));
  }

  return report.passed ? 0 : 1;
}

if (typeof require !== 'undefined' && typeof module !== 'undefined' && require.main === module) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      console.error(`[sunshade-ui-audit] Fatal error: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    });
}
