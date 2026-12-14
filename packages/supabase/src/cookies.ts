import type { CookieOptions } from '@supabase/ssr';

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

/**
 * Identifies numbered `sb-<ref>-auth-token.<index>` cookies present in existingCookies
 * that are no longer present in cookiesToSet for an auth-token write on the same ref.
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
 * both `.sunshade.icu` and host-only scopes so stale chunks are evicted immediately.
 */
export function buildOrphanedChunkDeletions(
  orphanedNames: readonly string[],
  options: {
    isSunShadeDomain: boolean;
    isSecure: boolean;
    path?: string;
  }
): NormalizedCookieToSet[] {
  if (!orphanedNames.length) return [];

  const path = options.path || '/';
  const epoch = new Date(0);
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
    const domainDeletion: NormalizedCookieToSet = {
      name,
      value: '',
      options: {
        path,
        domain: SSO_DOMAIN,
        maxAge: 0,
        expires: epoch,
        sameSite: 'lax',
        secure: options.isSecure,
      },
    };

    // Place the primary scope second so stores keyed solely by cookie name (e.g. Next.js cookies())
    // retain the active scope while raw Set-Cookie handlers emit both headers.
    if (options.isSunShadeDomain) {
      deletions.push(hostOnlyDeletion, domainDeletion);
    } else {
      deletions.push(domainDeletion, hostOnlyDeletion);
    }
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
    (c) =>
      c.name.startsWith('sb-') &&
      c.value.length > 0 &&
      c.options?.maxAge !== 0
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
