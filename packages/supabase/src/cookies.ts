import type { CookieOptions, CookieOptionsWithName } from '@supabase/ssr';

export const SSO_DOMAIN = '.sunshade.icu';
export const AUTH_TOKEN_CHUNK_REGEX = /^sb-([a-z0-9]+)-auth-token\.(\d+)$/;
export const AUTH_TOKEN_BASE_REGEX = /^sb-([a-z0-9]+)-auth-token(?:\.(\d+))?$/;
export const DEFAULT_SESSION_WARNING_BYTES = 4096;
export const DEFAULT_SINGLE_COOKIE_WARNING_BYTES = 3800;

export interface CookieToSet {
  name: string;
  value: string;
  options?: CookieOptions;
}

export interface NormalizedCookieToSet {
  name: string;
  value: string;
  options: CookieOptions;
}

export interface SupabaseLogger {
  warn: (message: string, meta?: Record<string, unknown>) => void;
}

export interface CookieByteBreakdown {
  name: string;
  bytes: number;
}

const textEncoder = new TextEncoder();

export function isSunShadeHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase().split(':')[0];
  return normalized === 'sunshade.icu' || normalized.endsWith('.sunshade.icu');
}

export function isLocalHostname(hostname?: string): boolean {
  if (!hostname) return false;
  const normalized = hostname.trim().toLowerCase().split(':')[0];
  return (
    normalized === 'localhost' ||
    normalized === '127.0.0.1' ||
    normalized === '::1' ||
    normalized === '[::1]'
  );
}

/**
 * Returns the serialized UTF-8 byte length of a cookie `name=value` pair.
 */
export function getCookieByteLength(name: string, value: string): number {
  return textEncoder.encode(`${encodeURIComponent(name)}=${encodeURIComponent(value)}`).length;
}

export function isDeletionCookie(cookie: CookieToSet): boolean {
  if (cookie.value === '' || cookie.options?.maxAge === 0) {
    return true;
  }
  if (cookie.options?.expires !== undefined) {
    return new Date(cookie.options.expires).getTime() <= Date.now();
  }
  return false;
}

/**
 * Identifies numbered `sb-<ref>-auth-token.<index>` cookies present in existingCookies
 * that are no longer present in cookiesToSet for an auth-token write on the same ref.
 *
 * NOTE: Only call this when `cookiesToSet` represents the complete chunk set (e.g. browser
 * `setItem`) or when an unchunked `sb-<ref>-auth-token` replaces numbered chunks. On SSR server
 * updates, `@supabase/ssr` omits unchanged chunks from `cookiesToSet` and emits explicit
 * `maxAge: 0` deletions for removed chunks.
 */
export function findOrphanedAuthTokenChunks(
  existingCookies: readonly { name: string }[],
  cookiesToSet: readonly { name: string }[]
): string[] {
  if (!existingCookies.length || !cookiesToSet.length) return [];

  const activeRefs = new Set<string>();
  const incomingNames = new Set<string>();

  for (const cookie of cookiesToSet) {
    incomingNames.add(cookie.name);
    const match = AUTH_TOKEN_BASE_REGEX.exec(cookie.name);
    if (match?.[1]) {
      activeRefs.add(match[1]);
    }
  }

  if (activeRefs.size === 0) return [];

  const orphaned = new Map<string, number>();
  for (const existing of existingCookies) {
    if (incomingNames.has(existing.name)) continue;
    const match = AUTH_TOKEN_CHUNK_REGEX.exec(existing.name);
    if (!match) continue;
    const [, ref, indexStr] = match;
    if (activeRefs.has(ref)) {
      orphaned.set(existing.name, Number.parseInt(indexStr, 10));
    }
  }

  return Array.from(orphaned.entries())
    .sort((a, b) => a[1] - b[1])
    .map(([name]) => name);
}

/**
 * Builds maxAge: 0 / expires: epoch deletion cookies for orphaned chunks across
 * the active domain scope (`.sunshade.icu` or custom domain when configured) and host-only scope
 * so stale chunks are evicted immediately without emitting unrelated domains on preview hosts.
 */
export function buildOrphanedChunkDeletions(
  orphanedNames: readonly string[],
  options: {
    isSunShadeDomain: boolean;
    isSecure: boolean;
    path?: string;
    domain?: string;
  }
): NormalizedCookieToSet[] {
  if (!orphanedNames.length) return [];

  const path = options.path || '/';
  const epoch = new Date(0);
  const effectiveDomain = options.domain ?? (options.isSunShadeDomain ? SSO_DOMAIN : undefined);
  const deletions: NormalizedCookieToSet[] = [];

  for (const name of orphanedNames) {
    const hostOnlyDeletion: NormalizedCookieToSet = {
      name,
      value: '',
      options: {
        path,
        maxAge: 0,
        expires: epoch,
        sameSite: 'lax',
        secure: options.isSecure,
      },
    };

    if (!effectiveDomain) {
      deletions.push(hostOnlyDeletion);
      continue;
    }

    const domainDeletion: NormalizedCookieToSet = {
      name,
      value: '',
      options: {
        path,
        domain: effectiveDomain,
        maxAge: 0,
        expires: epoch,
        sameSite: 'lax',
        secure: options.isSecure,
      },
    };

    // Place the primary domain scope second so stores keyed solely by cookie name (e.g. Next.js
    // ResponseCookies) retain the active domain deletion while raw Set-Cookie handlers emit both.
    deletions.push(hostOnlyDeletion, domainDeletion);
  }

  return deletions;
}

/**
 * Emits a structured warning (without token values) when `sb-*` cookies exceed
 * the single-cookie / 4 KB session budget or fragment into multiple chunks.
 */
export function emitCookieSizeWarning(
  cookiesToSet: readonly CookieToSet[],
  options?: {
    logger?: SupabaseLogger;
    warningThresholdBytes?: number;
    singleCookieWarningBytes?: number;
  }
): {
  exceeded: boolean;
  totalBytes: number;
  chunkCount: number;
  authChunkCount: number;
  cookies: CookieByteBreakdown[];
} {
  const warningThresholdBytes = options?.warningThresholdBytes ?? DEFAULT_SESSION_WARNING_BYTES;
  const singleCookieWarningBytes =
    options?.singleCookieWarningBytes ?? DEFAULT_SINGLE_COOKIE_WARNING_BYTES;

  const sbCookies = cookiesToSet.filter(
    (c) => c.name.startsWith('sb-') && !isDeletionCookie(c)
  );

  const breakdown: CookieByteBreakdown[] = sbCookies.map((c) => ({
    name: c.name,
    bytes: getCookieByteLength(c.name, c.value),
  }));

  const totalBytes = breakdown.reduce((sum, item) => sum + item.bytes, 0);
  const maxSingleBytes = breakdown.reduce((max, item) => Math.max(max, item.bytes), 0);
  const authChunkCount = breakdown.filter((c) => AUTH_TOKEN_CHUNK_REGEX.test(c.name)).length;
  const exceeded =
    totalBytes > warningThresholdBytes ||
    authChunkCount > 1 ||
    maxSingleBytes > singleCookieWarningBytes;

  if (exceeded) {
    const payload = {
      event: 'supabase.auth.cookie_budget_exceeded',
      totalBytes,
      thresholdBytes: warningThresholdBytes,
      singleCookieLimitBytes: singleCookieWarningBytes,
      chunkCount: breakdown.length,
      authChunkCount,
      cookies: breakdown,
    };
    if (options?.logger) {
      options.logger.warn(
        '[digitalcanopy/supabase] Auth session cookie payload exceeds 4KB/single-chunk budget',
        payload
      );
    } else {
      console.warn(
        '[digitalcanopy/supabase] Auth session cookie payload exceeds 4KB/single-chunk budget',
        payload
      );
    }
  }

  return {
    exceeded,
    totalBytes,
    chunkCount: breakdown.length,
    authChunkCount,
    cookies: breakdown,
  };
}

/**
 * Normalizes outgoing `@supabase/ssr` cookies, preserves explicit host-only vs domain-scoped
 * deletions, strips `cookieOptions.name` so Next.js `ResponseCookies` keeps chunk names intact,
 * appends missing-scope / orphaned chunk deletions, and runs size telemetry.
 */
export function prepareSetAllCookies(
  cookiesToSet: readonly CookieToSet[],
  existingCookies: readonly { name: string; value?: string }[],
  config: {
    isServer: boolean;
    isSunShadeDomain: boolean;
    isSecure: boolean;
    cookieOptions?: CookieOptionsWithName;
    logger?: SupabaseLogger;
    warningThresholdBytes?: number;
    singleCookieWarningBytes?: number;
  }
): NormalizedCookieToSet[] {
  const { name: _omitConfiguredName, domain: configuredDomain, ...safeDefaults } =
    config.cookieOptions ?? {};
  const basePath = safeDefaults.path || '/';
  const effectiveDomain = configuredDomain ?? (config.isSunShadeDomain ? SSO_DOMAIN : undefined);
  const epoch = new Date(0);

  // Measure effective resulting sb-* cookies so partial server updates still detect >1 chunk / >4KB
  const resultingSbCookies = new Map<string, CookieToSet>();
  if (config.isServer) {
    for (const existing of existingCookies) {
      if (existing.name.startsWith('sb-') && typeof existing.value === 'string' && existing.value.length > 0) {
        resultingSbCookies.set(existing.name, { name: existing.name, value: existing.value });
      }
    }
  }
  for (const incoming of cookiesToSet) {
    if (!incoming.name.startsWith('sb-')) continue;
    if (isDeletionCookie(incoming)) {
      resultingSbCookies.delete(incoming.name);
    } else {
      resultingSbCookies.set(incoming.name, incoming);
    }
  }
  emitCookieSizeWarning(Array.from(resultingSbCookies.values()), {
    logger: config.logger,
    warningThresholdBytes: config.warningThresholdBytes,
    singleCookieWarningBytes: config.singleCookieWarningBytes,
  });

  const normalizedDeletions: NormalizedCookieToSet[] = [];
  const normalizedSetWrites: NormalizedCookieToSet[] = [];
  const emittedDeletions = new Set<string>(); // `${name}::${path}::${domain ?? 'host'}`

  for (const cookie of cookiesToSet) {
    const { name: _omitItemName, ...safeItemOptions } = (cookie.options ?? {}) as CookieOptionsWithName;
    if (isDeletionCookie(cookie)) {
      // Preserve upstream deletion scope verbatim: omitted `domain` means host-only.
      const deletionOpts: CookieOptions = {
        path: basePath,
        sameSite: 'lax',
        secure: config.isSecure,
        ...safeDefaults,
        ...safeItemOptions,
        maxAge: safeItemOptions.maxAge ?? 0,
        expires: safeItemOptions.expires ?? epoch,
      };
      emittedDeletions.add(
        `${cookie.name}::${deletionOpts.path || '/'}::${deletionOpts.domain ?? 'host'}`
      );
      normalizedDeletions.push({
        name: cookie.name,
        value: '',
        options: deletionOpts,
      });
    } else {
      normalizedSetWrites.push({
        name: cookie.name,
        value: cookie.value,
        options: {
          path: basePath,
          sameSite: 'lax',
          secure: config.isSecure,
          ...(effectiveDomain ? { domain: effectiveDomain } : {}),
          ...safeDefaults,
          ...safeItemOptions,
        },
      });
    }
  }

  // Determine orphaned chunk names to delete across both scopes
  let orphanedNames: string[];
  if (!config.isServer) {
    // Browser storage always writes the full chunk set for an auth token.
    orphanedNames = findOrphanedAuthTokenChunks(existingCookies, cookiesToSet);
  } else {
    // On the server, @supabase/ssr omits unchanged chunks and emits explicit deletions for removed ones.
    // Only infer orphaned numbered chunks if an unchunked `sb-<ref>-auth-token` write replaces them.
    const unchunkedRefs = new Set<string>();
    const hasNumberedWrite = new Set<string>();
    for (const c of cookiesToSet) {
      const chunkMatch = AUTH_TOKEN_CHUNK_REGEX.exec(c.name);
      if (chunkMatch?.[1]) {
        hasNumberedWrite.add(chunkMatch[1]);
        continue;
      }
      const baseMatch = AUTH_TOKEN_BASE_REGEX.exec(c.name);
      if (baseMatch?.[1] && !isDeletionCookie(c)) {
        unchunkedRefs.add(baseMatch[1]);
      }
    }
    orphanedNames = [];
    if (unchunkedRefs.size > 0) {
      for (const existing of existingCookies) {
        const match = AUTH_TOKEN_CHUNK_REGEX.exec(existing.name);
        if (match && unchunkedRefs.has(match[1]) && !hasNumberedWrite.has(match[1])) {
          orphanedNames.push(existing.name);
        }
      }
    }
  }

  // Ensure any explicit auth-token deletion also clears the complementary scope if missing
  for (const cookie of cookiesToSet) {
    if (isDeletionCookie(cookie) && AUTH_TOKEN_BASE_REGEX.test(cookie.name)) {
      if (!orphanedNames.includes(cookie.name)) {
        orphanedNames.push(cookie.name);
      }
    }
  }

  const extraDeletions = buildOrphanedChunkDeletions(orphanedNames, {
    isSunShadeDomain: config.isSunShadeDomain,
    isSecure: config.isSecure,
    path: basePath,
    domain: effectiveDomain,
  }).filter((del) => {
    const key = `${del.name}::${del.options.path || '/'}::${del.options.domain ?? 'host'}`;
    if (emittedDeletions.has(key)) return false;
    emittedDeletions.add(key);
    return true;
  });

  // Order deletions per (name, path) so complementary deletions come first and the primary
  // effectiveDomain (or host-only when effectiveDomain is undefined) deletion is always last.
  // Name-keyed stores like Next.js ResponseCookies keep only the final entry per name.
  const deletionBuckets = new Map<string, NormalizedCookieToSet[]>();
  for (const del of [...normalizedDeletions, ...extraDeletions]) {
    const bucketKey = `${del.name}::${del.options.path || '/'}`;
    const bucket = deletionBuckets.get(bucketKey);
    if (bucket) {
      bucket.push(del);
    } else {
      deletionBuckets.set(bucketKey, [del]);
    }
  }
  const allDeletions: NormalizedCookieToSet[] = [];
  for (const bucket of deletionBuckets.values()) {
    bucket.sort((a, b) => {
      const aIsPrimary = (a.options.domain ?? undefined) === effectiveDomain ? 1 : 0;
      const bIsPrimary = (b.options.domain ?? undefined) === effectiveDomain ? 1 : 0;
      return aIsPrimary - bIsPrimary;
    });
    allDeletions.push(...bucket);
  }

  return [...allDeletions, ...normalizedSetWrites];
}
