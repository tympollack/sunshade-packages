import fs from 'node:fs';
import path from 'node:path';
import {
  chromium,
  type Browser,
  type BrowserContext,
  type BrowserContextOptions,
  type Page,
  type Response,
} from 'playwright';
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

export function normalizeRouteKey(route: string): string {
  const trimmed = route.trim();
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    try {
      const parsed = new URL(trimmed);
      const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
      return `${parsed.origin}${pathname}${parsed.search}${parsed.hash}`;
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
  let lastDocResponse: { status: number; url: string } | null = null;
  const onResponse = (res: Response) => {
    try {
      const req = res.request();
      if (req.resourceType() === 'document' && req.frame() === page.mainFrame()) {
        lastDocResponse = { status: res.status(), url: res.url() };
      }
    } catch {
      // Ignore responses from detached or closed frames
    }
  };
  const checkDocumentStatus = (fallbackResponse?: Response | null): string | null => {
    if (lastDocResponse && lastDocResponse.status >= 400) {
      return `HTTP ${lastDocResponse.status} returned for ${lastDocResponse.url}`;
    }
    if (fallbackResponse && fallbackResponse.status() >= 400) {
      return `HTTP ${fallbackResponse.status()} returned for ${targetUrl}`;
    }
    return null;
  };
  const failWithError = (error: string, finalUrl = page.url()): RouteViewportReport => ({
    route,
    url: targetUrl,
    finalUrl,
    authenticated: validation?.authenticated,
    viewport,
    passed: false,
    durationMs: Date.now() - startedAt,
    violations: [],
    error,
  });

  const ensureLandmarkVisible = async (waitTimeoutMs: number): Promise<string | null> => {
    if (!validation?.waitForSelector) {
      return null;
    }
    try {
      await page.locator(validation.waitForSelector).first().waitFor({
        state: 'visible',
        timeout: waitTimeoutMs,
      });
      return null;
    } catch {
      const afterWaitUrl = page.url();
      const postWaitRedirectError = validateRouteIdentity(route, targetUrl, afterWaitUrl, validation);
      const postWaitStatusError = checkDocumentStatus();
      return (
        postWaitStatusError ||
        postWaitRedirectError ||
        `Route landmark selector "${validation.waitForSelector}" was not visible on ${route} within ${waitTimeoutMs}ms`
      );
    }
  };

  page.on('response', onResponse);

  try {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    const response = await page.goto(targetUrl, {
      waitUntil: 'domcontentloaded',
      timeout: timeoutMs,
    });

    const initialFinalUrl = page.url();
    const initialStatusError = checkDocumentStatus(response);
    if (initialStatusError) {
      return failWithError(initialStatusError, initialFinalUrl);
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
      return failWithError(redirectError);
    }

    const postRedirectStatusError = checkDocumentStatus();
    if (postRedirectStatusError) {
      return failWithError(postRedirectStatusError);
    }

    const initialLandmarkError = await ensureLandmarkVisible(timeoutMs);
    if (initialLandmarkError) {
      return failWithError(initialLandmarkError);
    }

    // Allow client-side hydration and fonts/styles to settle
    await page.waitForTimeout(200);

    // Re-check document status, route identity, and landmark survival after hydration
    const settledStatusError = checkDocumentStatus();
    if (settledStatusError) {
      return failWithError(settledStatusError);
    }

    const settledUrl = page.url();
    const settledRedirectError = validateRouteIdentity(route, targetUrl, settledUrl, validation);
    if (settledRedirectError) {
      return failWithError(settledRedirectError, settledUrl);
    }

    const settledLandmarkError = await ensureLandmarkVisible(Math.min(timeoutMs, 1000));
    if (settledLandmarkError) {
      return failWithError(settledLandmarkError);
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

    // 3. Re-verify document status, route identity, and landmark after audit checks
    const finalUrl = page.url();
    const finalStatusError = checkDocumentStatus();
    if (finalStatusError) {
      return {
        route,
        url: targetUrl,
        finalUrl,
        authenticated: validation?.authenticated,
        viewport,
        passed: false,
        durationMs: Date.now() - startedAt,
        violations,
        error: finalStatusError,
      };
    }

    const finalRedirectError = validateRouteIdentity(route, targetUrl, finalUrl, validation);
    if (finalRedirectError) {
      return {
        route,
        url: targetUrl,
        finalUrl,
        authenticated: validation?.authenticated,
        viewport,
        passed: false,
        durationMs: Date.now() - startedAt,
        violations,
        error: finalRedirectError,
      };
    }

    if (validation?.waitForSelector) {
      const stillVisible = await page.locator(validation.waitForSelector).first().isVisible();
      if (!stillVisible) {
        return {
          route,
          url: targetUrl,
          finalUrl,
          authenticated: validation?.authenticated,
          viewport,
          passed: false,
          durationMs: Date.now() - startedAt,
          violations,
          error: `Route landmark selector "${validation.waitForSelector}" disappeared on ${route} during audit`,
        };
      }
    }

    return {
      route,
      url: targetUrl,
      finalUrl,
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
  } finally {
    page.off('response', onResponse);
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
                const isLoopbackOrigin = (origin: string): boolean => {
                  try {
                    const hostname = new URL(origin).hostname;
                    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '::1' || hostname === '[::1]';
                  } catch {
                    return false;
                  }
                };
                await authContext.route('**/*', async (intercepted) => {
                  const req = intercepted.request();
                  const reqUrl = req.url();
                  let reqOrigin = '';
                  let isAllowedOrigin = false;
                  try {
                    reqOrigin = new URL(reqUrl).origin;
                    isAllowedOrigin = allowedOrigins.has(reqOrigin);
                  } catch {
                    isAllowedOrigin = false;
                  }
                  if (!isAllowedOrigin) {
                    await intercepted.continue();
                    return;
                  }

                  const mergedHeaders = mergeRequestHeaders(req.headers(), extraHeaders);
                  // Use maxRedirects: 0 + fulfill so Playwright never carries overridden
                  // auth headers across a cross-origin HTTP redirect.
                  const fetched = await intercepted.fetch({
                    maxRedirects: 0,
                    headers: mergedHeaders,
                  });
                  const status = fetched.status();
                  const isRedirect = status >= 300 && status < 400;
                  const method = req.method().toUpperCase();
                  if (
                    !isRedirect &&
                    (method === 'GET' || method === 'HEAD') &&
                    req.resourceType() === 'document' &&
                    isLoopbackOrigin(reqOrigin)
                  ) {
                    // For loopback non-redirecting documents, continue natively so Chromium
                    // retains loopback IPAddressSpace for local cross-port subresources.
                    await fetched.dispose();
                    await intercepted.continue({ headers: mergedHeaders });
                    return;
                  }
                  await intercepted.fulfill({ response: fetched });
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
