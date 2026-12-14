import {
  createServerClient as createSSRServerClient,
  type CookieMethodsServer,
  type CookieOptionsWithName,
} from '@supabase/ssr';
import type { SupabaseClient, SupabaseClientOptions } from '@supabase/supabase-js';
import {
  SSO_DOMAIN,
  isLocalHostname,
  isSunShadeHostname,
  prepareSetAllCookies,
  type CookieToSet,
  type SupabaseLogger,
} from './cookies';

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
