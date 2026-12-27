import {
  createServerClient as createSSRServerClient,
  type CookieMethodsServer,
  type CookieOptions,
  type CookieOptionsWithName,
} from '@supabase/ssr';
import {
  createClient as createSupabaseClient,
  type SupabaseClient,
  type SupabaseClientOptions,
} from '@supabase/supabase-js';
import {
  SSO_DOMAIN,
  isLocalHostname,
  isSunShadeHostname,
  prepareSetAllCookies,
  type CookieToSet,
  type NormalizedCookieToSet,
  type SupabaseLogger,
} from './cookies';

export interface HeadersLike {
  append: (name: string, value: string) => void;
  set?: (name: string, value: string) => void;
}

/**
 * Serializes a single cookie write or deletion into a RFC 6265 `Set-Cookie` header value.
 */
export function serializeSetCookie(
  name: string,
  value: string,
  options: CookieOptions = {}
): string {
  const parts = [`${encodeURIComponent(name)}=${encodeURIComponent(value)}`];
  parts.push(`Path=${options.path || '/'}`);

  if (typeof options.maxAge === 'number') {
    parts.push(`Max-Age=${Math.floor(options.maxAge)}`);
  }
  if (options.expires) {
    parts.push(`Expires=${new Date(options.expires).toUTCString()}`);
  }
  if (options.domain) {
    parts.push(`Domain=${options.domain}`);
  }
  if (options.sameSite !== undefined) {
    const sameSite =
      options.sameSite === true
        ? 'Strict'
        : options.sameSite === false
          ? null
          : options.sameSite === 'strict'
            ? 'Strict'
            : options.sameSite === 'none'
              ? 'None'
              : 'Lax';
    if (sameSite) {
      parts.push(`SameSite=${sameSite}`);
    }
  }
  if (options.secure) {
    parts.push('Secure');
  }
  if (options.httpOnly) {
    parts.push('HttpOnly');
  }
  return parts.join('; ');
}

/**
 * Scope-preserving response adapter that appends one `Set-Cookie` header per entry
 * (never collapsing host-only and domain-scoped deletions sharing the same cookie name
 * as name-keyed `ResponseCookies.set()` stores do).
 */
export function applySetCookiesToHeaders(
  targetHeaders: HeadersLike,
  cookiesToSet: readonly NormalizedCookieToSet[],
  cacheHeaders?: Record<string, string>
): void {
  for (const { name, value, options } of cookiesToSet) {
    targetHeaders.append('Set-Cookie', serializeSetCookie(name, value, options));
  }
  if (cacheHeaders && targetHeaders.set) {
    for (const [key, val] of Object.entries(cacheHeaders)) {
      targetHeaders.set(key, val);
    }
  }
}

export interface CreateServerClientOptions<SchemaName extends string = 'public'>
  extends SupabaseClientOptions<SchemaName> {
  cookies: CookieMethodsServer;
  cookieOptions?: CookieOptionsWithName;
  cookieEncoding?: 'raw' | 'base64url';
  host?: string;
  isSunShadeDomain?: boolean;
  isSecure?: boolean;
  logger?: SupabaseLogger;
  warningThresholdBytes?: number;
  singleCookieWarningBytes?: number;
}

export function createServerClient<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors the upstream @supabase/supabase-js generic contract; unknown would change consumer semantics
  Database = any,
  SchemaName extends string & keyof Omit<Database, '__InternalSupabase'> = 'public' extends keyof Omit<
    Database,
    '__InternalSupabase'
  >
    ? 'public'
    : string & keyof Omit<Database, '__InternalSupabase'>,
>(
  supabaseUrl: string,
  supabaseKey: string,
  options: CreateServerClientOptions<SchemaName>
): SupabaseClient<Database, SchemaName> {
  const host = options.host ?? '';
  const isSunShadeDomain =
    options.isSunShadeDomain ??
    (options.cookieOptions?.domain === SSO_DOMAIN || isSunShadeHostname(host));
  const isLocal = isLocalHostname(host);
  const isSecure =
    options.isSecure ??
    options.cookieOptions?.secure ??
    (process.env.NODE_ENV === 'production' && !isLocal);
  const basePath = options.cookieOptions?.path || '/';

  const defaultCookieOptions: CookieOptionsWithName = {
    path: basePath,
    sameSite: 'lax',
    secure: isSecure,
    ...(isSunShadeDomain ? { domain: SSO_DOMAIN } : {}),
    ...options.cookieOptions,
  };

  const userGetAll = options.cookies.getAll;
  const userSetAll = options.cookies.setAll;

  const wrappedCookies: CookieMethodsServer = {
    ...(options.cookies.encode ? { encode: options.cookies.encode } : {}),
    getAll: userGetAll,
    setAll: async (cookiesToSet: CookieToSet[], headers: Record<string, string>) => {
      const existingCookies = (await userGetAll()) ?? [];
      const allCookiesToWrite = prepareSetAllCookies(cookiesToSet, existingCookies, {
        isServer: true,
        isSunShadeDomain,
        isSecure,
        cookieOptions: options.cookieOptions,
        logger: options.logger,
        warningThresholdBytes: options.warningThresholdBytes,
        singleCookieWarningBytes: options.singleCookieWarningBytes,
      });

      if (!userSetAll) return;
      await userSetAll(allCookiesToWrite, headers);
    },
  };

  const {
    cookies: _ignoredCookies,
    cookieOptions: _ignoredCookieOptions,
    host: _ignoredHost,
    isSunShadeDomain: _ignoredSunshadeDomain,
    isSecure: _ignoredSecure,
    logger: _ignoredLogger,
    warningThresholdBytes: _ignoredWarn,
    singleCookieWarningBytes: _ignoredSingleWarn,
    ...restOptions
  } = options;

  return createSSRServerClient<Database, SchemaName>(supabaseUrl, supabaseKey, {
    ...restOptions,
    cookieOptions: defaultCookieOptions,
    cookies: wrappedCookies,
  });
}

export type CreateServiceClientOptions<SchemaName extends string = 'public'> =
  SupabaseClientOptions<SchemaName>;

/**
 * Creates a stateless server-only Supabase client using a service-role key.
 * Defaults `auth.persistSession` and `auth.autoRefreshToken` to `false`.
 * NEVER import or call this from client components or browser bundles.
 */
export function createServiceClient<
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mirrors the upstream @supabase/supabase-js generic contract; unknown would change consumer semantics
  Database = any,
  SchemaName extends string & keyof Omit<Database, '__InternalSupabase'> = 'public' extends keyof Omit<
    Database,
    '__InternalSupabase'
  >
    ? 'public'
    : string & keyof Omit<Database, '__InternalSupabase'>,
>(
  supabaseUrl: string,
  supabaseKey: string,
  options?: CreateServiceClientOptions<SchemaName>
): SupabaseClient<Database, SchemaName> {
  if (!supabaseUrl || !supabaseKey) {
    throw new Error(
      '[digitalcanopy/supabase] Missing supabaseUrl or supabaseKey for createServiceClient'
    );
  }

  return createSupabaseClient(supabaseUrl, supabaseKey, {
    ...options,
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      ...options?.auth,
    },
  } as SupabaseClientOptions<SchemaName>) as unknown as SupabaseClient<Database, SchemaName>;
}
