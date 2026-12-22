import fs from 'node:fs';
import path from 'node:path';
import type { BrowserContext, BrowserContextOptions, CDPSession, Page } from 'playwright';
import type { AuditOptions, RouteSpec, RouteTarget, RouteValidationOptions } from './types';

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

export function normalizePathname(rawPathname: string): string {
  return rawPathname.replace(/\/+$/, '') || '/';
}

export function validateRouteIdentity(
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

export function loadStorageState(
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

export interface ResolvedRoute {
  route: string;
  useAuthContext: boolean;
  missingAuthCredentials: boolean;
  validation: RouteValidationOptions;
}

export function resolveRoute(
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

function getHeaderValueCaseInsensitive(
  headers: Record<string, unknown>,
  targetName: string
): string | undefined {
  const lower = targetName.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower && value !== undefined && value !== null) {
      return String(value);
    }
  }
  return undefined;
}

function shouldAttachAuthHeaders(
  requestUrl: string,
  requestHeaders: Record<string, unknown>,
  resourceType: string | undefined,
  allowedOrigins: Set<string>
): boolean {
  let reqOrigin: string;
  try {
    reqOrigin = new URL(requestUrl).origin;
  } catch {
    return false;
  }
  if (!allowedOrigins.has(reqOrigin)) {
    return false;
  }

  const originHeader = getHeaderValueCaseInsensitive(requestHeaders, 'origin');
  if (originHeader && originHeader !== 'null') {
    try {
      if (!allowedOrigins.has(new URL(originHeader).origin)) {
        return false;
      }
    } catch {
      return false;
    }
  }

  const secFetchSite = getHeaderValueCaseInsensitive(requestHeaders, 'sec-fetch-site');
  if (secFetchSite === 'cross-site' && resourceType !== 'Document') {
    return false;
  }

  return true;
}

/**
 * Uses CDP Fetch.requestPaused on the authenticated page so Chromium evaluates every
 * individual redirect hop without duplicating requests, breaking loopback LNA checks,
 * adding synthetic CORS headers, or leaking credentials across origins.
 */
export async function attachOriginScopedHeaders(
  context: BrowserContext,
  page: Page,
  allowedOrigins: Set<string>,
  extraHeaders: Record<string, string>
): Promise<() => Promise<void>> {
  const cdp: CDPSession = await context.newCDPSession(page);
  const lowerExtraKeys = new Set(Object.keys(extraHeaders).map((k) => k.toLowerCase()));
  let closed = false;

  const onRequestPaused = async (event: {
    requestId: string;
    resourceType?: string;
    request: { url: string; headers?: Record<string, unknown> };
  }) => {
    if (closed) {
      return;
    }
    const reqHeaders = event.request.headers ?? {};
    const filtered: Array<{ name: string; value: string }> = [];
    for (const [name, value] of Object.entries(reqHeaders)) {
      if (!lowerExtraKeys.has(name.toLowerCase()) && value !== undefined && value !== null) {
        filtered.push({ name, value: String(value) });
      }
    }
    if (shouldAttachAuthHeaders(event.request.url, reqHeaders, event.resourceType, allowedOrigins)) {
      for (const [name, value] of Object.entries(extraHeaders)) {
        filtered.push({ name, value });
      }
    }
    try {
      await cdp.send('Fetch.continueRequest', {
        requestId: event.requestId,
        headers: filtered,
      });
    } catch {
      // Context/page may have closed or request already canceled
    }
  };

  cdp.on('Fetch.requestPaused', onRequestPaused);
  await cdp.send('Fetch.enable', {
    patterns: [{ urlPattern: '*', requestStage: 'Request' }],
  });

  return async () => {
    closed = true;
    cdp.off('Fetch.requestPaused', onRequestPaused);
    try {
      await cdp.detach();
    } catch {
      // Ignore already-detached CDP sessions during teardown
    }
  };
}
