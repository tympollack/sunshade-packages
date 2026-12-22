import fs from 'node:fs';
import path from 'node:path';
import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type Page } from 'playwright';
import { AxeBuilder } from '@axe-core/playwright';
import type {
  AuditOptions,
  AuditReport,
  AuditViolation,
  RouteSpec,
  RouteTarget,
  RouteValidationOptions,
  RouteViewportReport,
  ViewportSpec,
} from './types';
import { evaluateDomGuardrails } from './domChecks';

async function launchAuditBrowser(executablePath?: string): Promise<Browser> {
  if (executablePath) {
    return chromium.launch({ headless: true, executablePath });
  }

  try {
    return await chromium.launch({ headless: true });
  } catch (primaryErr) {
    const channels: Array<'chrome' | 'msedge'> = ['chrome', 'msedge'];
    for (const channel of channels) {
      try {
        return await chromium.launch({ headless: true, channel });
      } catch {
        // Try next available system browser channel
      }
    }
    throw primaryErr;
  }
}

function buildTargetUrl(baseUrl: string, route: string): string {
  if (route.startsWith('http://') || route.startsWith('https://')) {
    return route;
  }
  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const normalizedRoute = route.startsWith('/') ? route : `/${route}`;
  return `${normalizedBase}${normalizedRoute}`;
}

function normalizeRouteKey(route: string): string {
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

function normalizePathname(rawPathname: string): string {
  return rawPathname.replace(/\/+$/, '') || '/';
}

function validateRouteIdentity(
  route: string,
  targetUrl: string,
  finalUrlStr: string,
  validation?: RouteValidationOptions
): string | null {
  if (!validation?.assertNoRedirect && !validation?.expectedPath) {
    return null;
  }

  let expectedUrl: URL;
  let finalUrl: URL;
  try {
    const base = new URL(targetUrl);
    expectedUrl = validation.expectedPath
      ? new URL(validation.expectedPath, base.origin)
      : base;
    finalUrl = new URL(finalUrlStr);
  } catch {
    return `Route identity validation failed for ${route}: invalid URL (${finalUrlStr})`;
  }

  if (
    finalUrl.origin !== expectedUrl.origin ||
    normalizePathname(finalUrl.pathname) !== normalizePathname(expectedUrl.pathname)
  ) {
    return `Route identity check failed for ${route}: expected ${expectedUrl.origin}${normalizePathname(expectedUrl.pathname)}, got ${finalUrl.origin}${normalizePathname(finalUrl.pathname)}`;
  }

  return null;
}

function loadStorageState(
  storageState: AuditOptions['storageState']
): BrowserContextOptions['storageState'] | undefined {
  if (!storageState) {
    return undefined;
  }
  if (typeof storageState !== 'string') {
    return storageState;
  }
  const resolved = path.resolve(storageState);
  if (!fs.existsSync(resolved)) {
    throw new Error(`Audit storageState file not found: ${resolved}`);
  }
  let raw: string;
  try {
    raw = fs.readFileSync(resolved, 'utf8');
  } catch {
    throw new Error(`Unable to read audit storageState file: ${resolved}`);
  }
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('storageState root must be a JSON object');
    }
    return parsed as BrowserContextOptions['storageState'];
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'invalid JSON';
    throw new Error(`Invalid audit storageState file (${resolved}): ${reason}`);
  }
}

interface ResolvedRoute {
  route: string;
  useAuthContext: boolean;
  missingAuthCredentials: boolean;
  validation: RouteValidationOptions;
}

function resolveRoute(
  target: RouteTarget,
  options: AuditOptions,
  hasAuthConfig: boolean,
  publicSet: Set<string>,
  authSet: Set<string>,
  selectorMap: Map<string, string>
): ResolvedRoute {
  const spec: RouteSpec = typeof target === 'string' ? { path: target } : target;
  const route = spec.path;
  const key = normalizeRouteKey(route);

  let wantsAuth: boolean;
  let explicitAuth: boolean;
  if (spec.auth !== undefined) {
    wantsAuth = spec.auth;
    explicitAuth = spec.auth;
  } else if (publicSet.has(key)) {
    wantsAuth = false;
    explicitAuth = false;
  } else if (authSet.size > 0) {
    wantsAuth = authSet.has(key);
    explicitAuth = wantsAuth;
  } else {
    wantsAuth = hasAuthConfig;
    explicitAuth = false;
  }

  const missingAuthCredentials = explicitAuth && !hasAuthConfig;
  const useAuthContext = wantsAuth && hasAuthConfig;
  const assertNoRedirect =
    spec.assertNoRedirect ?? Boolean(options.assertNoRedirect || wantsAuth || spec.expectedPath);
  const waitForSelector = spec.waitForSelector ?? options.waitForSelectors?.[route] ?? selectorMap.get(key);

  return {
    route,
    useAuthContext,
    missingAuthCredentials,
    validation: {
      assertNoRedirect,
      expectedPath: spec.expectedPath,
      waitForSelector,
      authenticated: useAuthContext,
    },
  };
}

function mergeRequestHeaders(
  baseHeaders: Record<string, string>,
  extraHeaders: Record<string, string>
): Record<string, string> {
  const lowerExtraKeys = new Set(Object.keys(extraHeaders).map((k) => k.toLowerCase()));
  const merged: Record<string, string> = {};
  for (const [k, v] of Object.entries(baseHeaders)) {
    if (!lowerExtraKeys.has(k.toLowerCase())) {
      merged[k] = v;
    }
  }
  for (const [k, v] of Object.entries(extraHeaders)) {
    merged[k] = v;
  }
  return merged;
}

export async function runPageAuditChecks(
  page: Page,
  viewport: ViewportSpec,
  route: string,
  targetUrl: string,
  timeoutMs = 15000,
  validation?: RouteValidationOptions
): Promise<RouteViewportReport> {
  const startedAt = Date.now();
  const violations: AuditViolation[] = [];

  try {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const response = await page.goto(targetUrl, {
      waitUntil: 'domcontentloaded',
      timeout: timeoutMs,
    });

    const initialFinalUrl = page.url();

    if (response && response.status() >= 400) {
      return {
        route,
        url: targetUrl,
        finalUrl: initialFinalUrl,
        authenticated: validation?.authenticated,
        viewport,
        passed: false,
        durationMs: Date.now() - startedAt,
        violations: [],
        error: `HTTP ${response.status()} returned for ${targetUrl}`,
      };
    }

    let redirectError = validateRouteIdentity(route, targetUrl, initialFinalUrl, validation);
    if (redirectError && validation?.expectedPath) {
      let expectedUrl: URL | null = null;
      try {
        const base = new URL(targetUrl);
        expectedUrl = new URL(validation.expectedPath, base.origin);
      } catch {
        expectedUrl = null;
      }
      if (expectedUrl) {
        try {
          await page.waitForURL(
            (candidate) =>
              candidate.origin === expectedUrl!.origin &&
              normalizePathname(candidate.pathname) === normalizePathname(expectedUrl!.pathname),
            { timeout: timeoutMs }
          );
          redirectError = validateRouteIdentity(route, targetUrl, page.url(), validation);
        } catch {
          redirectError = validateRouteIdentity(route, targetUrl, page.url(), validation);
        }
      }
    }
    if (redirectError) {
      return {
        route,
        url: targetUrl,
        finalUrl: page.url(),
        authenticated: validation?.authenticated,
        viewport,
        passed: false,
        durationMs: Date.now() - startedAt,
        violations: [],
        error: redirectError,
      };
    }

    if (validation?.waitForSelector) {
      try {
        await page.locator(validation.waitForSelector).first().waitFor({
          state: 'visible',
          timeout: timeoutMs,
        });
      } catch {
        const afterWaitUrl = page.url();
        const postWaitRedirectError = validateRouteIdentity(route, targetUrl, afterWaitUrl, validation);
        return {
          route,
          url: targetUrl,
          finalUrl: afterWaitUrl,
          authenticated: validation?.authenticated,
          viewport,
          passed: false,
          durationMs: Date.now() - startedAt,
          violations: [],
          error:
            postWaitRedirectError ||
            `Route landmark selector "${validation.waitForSelector}" was not visible on ${route} within ${timeoutMs}ms`,
        };
      }
    }

    // Allow client-side hydration and fonts/styles to settle
    await page.waitForTimeout(200);

    // Re-check route identity after hydration to catch client-side redirects
    const settledUrl = page.url();
    const settledRedirectError = validateRouteIdentity(route, targetUrl, settledUrl, validation);
    if (settledRedirectError) {
      return {
        route,
        url: targetUrl,
        finalUrl: settledUrl,
        authenticated: validation?.authenticated,
        viewport,
        passed: false,
        durationMs: Date.now() - startedAt,
        violations: [],
        error: settledRedirectError,
      };
    }

    // 1. Run axe-core WCAG 2.0/2.1 AA contrast & accessibility checks
    const axeResults = await new AxeBuilder({ page: page as any })
      .withTags(['wcag2a', 'wcag2aa'])
      .analyze();

    for (const v of axeResults.violations) {
      if (v.impact !== 'serious' && v.impact !== 'critical' && v.id !== 'color-contrast') {
        continue;
      }
      for (const node of v.nodes) {
        violations.push({
          category: 'axe-contrast-a11y',
          severity: 'error',
          selector: node.target.join(' ') || 'document',
          message: `[${v.id}] (${v.impact || 'serious'}) ${v.help}`,
          details: node.failureSummary,
        });
      }
    }

    // 2. Run deterministic layout, mobile nav, wrapping, scroll-clip, and image checks
    const domViolations = await page.evaluate(evaluateDomGuardrails, viewport.width);
    violations.push(...domViolations);

    return {
      route,
      url: targetUrl,
      finalUrl: page.url(),
      authenticated: validation?.authenticated,
      viewport,
      passed: violations.length === 0,
      durationMs: Date.now() - startedAt,
      violations,
    };
  } catch (err) {
    return {
      route,
      url: targetUrl,
      finalUrl: typeof page.url === 'function' ? page.url() : undefined,
      authenticated: validation?.authenticated,
      viewport,
      passed: false,
      durationMs: Date.now() - startedAt,
      violations,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function sanitizeTerminalText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ').replace(/\s+/g, ' ').trim();
}

export async function runAudit(options: AuditOptions): Promise<AuditReport> {
  if (!options.routes || options.routes.length === 0) {
    throw new Error('runAudit requires at least one route.');
  }
  if (!options.viewports || options.viewports.length === 0) {
    throw new Error('runAudit requires at least one viewport.');
  }

  const resolvedStorageState = loadStorageState(options.storageState);
  const hasHeaders = Boolean(options.extraHTTPHeaders && Object.keys(options.extraHTTPHeaders).length > 0);
  const hasAuthConfig = Boolean(resolvedStorageState || hasHeaders);

  const publicSet = new Set((options.publicRoutes ?? []).map(normalizeRouteKey));
  const authSet = new Set((options.authRoutes ?? []).map(normalizeRouteKey));
  const selectorMap = new Map<string, string>();
  if (options.waitForSelectors) {
    for (const [k, v] of Object.entries(options.waitForSelectors)) {
      selectorMap.set(normalizeRouteKey(k), v);
    }
  }

  const resolvedRoutes = options.routes.map((target) =>
    resolveRoute(target, options, hasAuthConfig, publicSet, authSet, selectorMap)
  );

  const startedAt = Date.now();
  const browser = await launchAuditBrowser(options.executablePath);
  const results: RouteViewportReport[] = [];

  try {
    for (const viewport of options.viewports) {
      const isMobile = viewport.width < 768;
      let unauthContext: BrowserContext | null = null;
      let unauthPage: Page | null = null;
      let authContext: BrowserContext | null = null;
      let authPage: Page | null = null;

      try {
        for (const item of resolvedRoutes) {
          const targetUrl = buildTargetUrl(options.url, item.route);
          if (item.missingAuthCredentials) {
            results.push({
              route: item.route,
              url: targetUrl,
              authenticated: false,
              viewport,
              passed: false,
              durationMs: 0,
              violations: [],
              error: `Authenticated route "${item.route}" requires storageState or extraHTTPHeaders, but no authentication credentials were configured.`,
            });
            continue;
          }

          let page: Page;
          if (item.useAuthContext) {
            if (!authContext) {
              authContext = await browser.newContext({
                viewport: { width: viewport.width, height: viewport.height },
                isMobile,
                hasTouch: isMobile,
                ...(resolvedStorageState ? { storageState: resolvedStorageState } : {}),
              });
              if (hasHeaders && options.extraHTTPHeaders) {
                const allowedOrigins = new Set<string>([new URL(options.url).origin]);
                for (const candidate of resolvedRoutes) {
                  if (
                    candidate.useAuthContext &&
                    (candidate.route.startsWith('http://') || candidate.route.startsWith('https://'))
                  ) {
                    allowedOrigins.add(new URL(candidate.route).origin);
                  }
                }
                const extraHeaders = options.extraHTTPHeaders;
                await authContext.route('**/*', async (intercepted) => {
                  const reqUrl = intercepted.request().url();
                  let isAllowedOrigin = false;
                  try {
                    isAllowedOrigin = allowedOrigins.has(new URL(reqUrl).origin);
                  } catch {
                    isAllowedOrigin = false;
                  }
                  if (isAllowedOrigin) {
                    await intercepted.continue({
                      headers: mergeRequestHeaders(intercepted.request().headers(), extraHeaders),
                    });
                  } else {
                    await intercepted.continue();
                  }
                });
              }
              authPage = await authContext.newPage();
            }
            page = authPage!;
          } else {
            if (!unauthContext) {
              unauthContext = await browser.newContext({
                viewport: { width: viewport.width, height: viewport.height },
                isMobile,
                hasTouch: isMobile,
              });
              unauthPage = await unauthContext.newPage();
            }
            page = unauthPage!;
          }

          const result = await runPageAuditChecks(
            page,
            viewport,
            item.route,
            targetUrl,
            options.timeoutMs ?? 15000,
            item.validation
          );
          results.push(result);
        }
      } finally {
        if (unauthContext) await unauthContext.close();
        if (authContext) await authContext.close();
      }
    }
  } finally {
    await browser.close();
  }

  const totalViolations = results.reduce((sum, r) => sum + r.violations.length + (r.error ? 1 : 0), 0);
  const passed = results.length > 0 && results.every((r) => r.passed);

  return {
    baseUrl: options.url,
    routes: resolvedRoutes.map((r) => r.route),
    viewports: options.viewports,
    passed,
    totalViolations,
    durationMs: Date.now() - startedAt,
    results,
  };
}

export function formatAuditReport(report: AuditReport): string {
  const lines: string[] = [];
  lines.push(`\nsunshade-ui-audit -> ${sanitizeTerminalText(report.baseUrl)} (${report.durationMs}ms)`);

  for (const r of report.results) {
    const vpLabel = `${sanitizeTerminalText(r.viewport.name)}:${r.viewport.width}x${r.viewport.height}`;
    const safeRoute = sanitizeTerminalText(r.route);
    const authBadge = r.authenticated ? ' [auth]' : '';
    if (r.passed) {
      lines.push(`  PASS  ${safeRoute}${authBadge} [${vpLabel}] (${r.durationMs}ms)`);
      continue;
    }

    lines.push(`  FAIL  ${safeRoute}${authBadge} [${vpLabel}] (${r.durationMs}ms)`);
    if (r.error) {
      lines.push(`    - [navigation-error] ${sanitizeTerminalText(r.error)}`);
    }
    for (const v of r.violations) {
      lines.push(
        `    - [${v.category}] selector="${sanitizeTerminalText(v.selector)}" :: ${sanitizeTerminalText(v.message)}`
      );
      if (v.details) {
        lines.push(`      details: ${sanitizeTerminalText(v.details)}`);
      }
    }
  }

  if (report.passed) {
    lines.push(`\nPASSED: 0 violations across ${report.results.length} route/viewport check(s).\n`);
  } else {
    lines.push(`\nFAILED: ${report.totalViolations} issue(s) found across ${report.results.length} route/viewport check(s).\n`);
  }

  return lines.join('\n');
}
