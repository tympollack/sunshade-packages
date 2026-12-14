import {
  createBrowserClient as createSSRBrowserClient,
  type CookieMethodsBrowser,
  type CookieOptions,
  type CookieOptionsWithName,
} from '@supabase/ssr';
import type { SupabaseClient, SupabaseClientOptions } from '@supabase/supabase-js';
import {
  SSO_DOMAIN,
  buildOrphanedChunkDeletions,
  emitCookieSizeWarning,
  findOrphanedAuthTokenChunks,
  isLocalHostname,
  isSunShadeHostname,
  type CookieToSet,
  type NormalizedCookieToSet,
  type SupabaseLogger,
} from './cookies';

export interface CreateBrowserClientOptions<SchemaName extends string = 'public'>
  extends SupabaseClientOptions<SchemaName> {
  cookies?: CookieMethodsBrowser;
  cookieOptions?: CookieOptionsWithName;
  cookieEncoding?: 'raw' | 'base64url';
  isSingleton?: boolean;
  logger?: SupabaseLogger;
  warningThresholdBytes?: number;
  singleCookieWarningBytes?: number;
}

const isBrowser = () => typeof window !== 'undefined' && typeof document !== 'undefined';

export function parseDocumentCookies(): { name: string; value: string }[] {
  if (!isBrowser()) return [];

  const raw = document.cookie;
  if (!raw) return [];

  return raw.split('; ').map((chunk) => {
    const eqIdx = chunk.indexOf('=');
    if (eqIdx === -1) return { name: chunk, value: '' };
    const name = chunk.slice(0, eqIdx);
    const value = chunk.slice(eqIdx + 1);
    try {
      return { name, value: decodeURIComponent(value) };
    } catch {
      return { name, value };
    }
  });
}

function serializeDocumentCookie(name: string, value: string, options: CookieOptions): string {
  const encoded = encodeURIComponent(value);
  const parts = [`${name}=${encoded}`, `Path=${options.path || '/'}`];

  if (typeof options.maxAge === 'number') {
    parts.push(`Max-Age=${options.maxAge}`);
  }
  if (options.expires) {
    parts.push(`Expires=${new Date(options.expires).toUTCString()}`);
  }
  if (options.domain) {
    parts.push(`domain=${options.domain}`);
  }

  parts.push(`SameSite=${options.sameSite === 'strict' ? 'Strict' : options.sameSite === 'none' ? 'None' : 'Lax'}`);

  if (options.secure) {
    parts.push('Secure');
  }

  return parts.join('; ');
}

function writeCookiesToDocument(cookiesToWrite: readonly NormalizedCookieToSet[]): void {
  if (!isBrowser()) return;
  for (const { name, value, options } of cookiesToWrite) {
    document.cookie = serializeDocumentCookie(name, value, options);
  }
}

export function createBrowserClient<
  Database = any,
  SchemaName extends string & keyof Omit<Database, '__InternalSupabase'> = 'public' extends keyof Omit<
    Database,
    '__InternalSupabase'
  >
    ? 'public'
    : string & keyof Omit<Database, '__InternalSupabase'>,
>(
  supabaseUrl?: string,
  supabaseKey?: string,
  options: CreateBrowserClientOptions<SchemaName> = {} as CreateBrowserClientOptions<SchemaName>
): SupabaseClient<Database, SchemaName> {
  const resolvedUrl = supabaseUrl ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const resolvedKey = supabaseKey ?? process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  const hostname = isBrowser() ? window.location.hostname : '';
  const isLocal = isLocalHostname(hostname);

  if (!resolvedUrl || !resolvedKey) {
    if (!isLocal) {
      throw new Error(
        '[Supabase] NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY must be set. ' +
          'Check Vercel → Settings → Environment Variables and ensure both vars are enabled for the Preview environment.'
      );
    }
  }

  const isSunShadeDomain =
    options.cookieOptions?.domain === SSO_DOMAIN || (isBrowser() && isSunShadeHostname(hostname));
  const isSecure =
    options.cookieOptions?.secure ?? (isBrowser() && window.location.protocol === 'https:');
  const basePath = options.cookieOptions?.path || '/';

  const defaultCookieOptions: CookieOptionsWithName = {
    path: basePath,
    sameSite: 'lax',
    secure: isSecure,
    ...(isSunShadeDomain ? { domain: SSO_DOMAIN } : {}),
    ...options.cookieOptions,
  };

  const userGetAll = options.cookies?.getAll;
  const userSetAll = options.cookies?.setAll;

  const wrappedCookies: CookieMethodsBrowser = {
    ...(options.cookies?.encode ? { encode: options.cookies.encode } : {}),
    getAll: async () => {
      if (userGetAll) {
        return (await userGetAll()) ?? [];
      }
      return parseDocumentCookies();
    },
    setAll: async (cookiesToSet: CookieToSet[], headers: Record<string, string>) => {
      const existingCookies = userGetAll ? (await userGetAll()) ?? [] : parseDocumentCookies();
      const orphanedNames = findOrphanedAuthTokenChunks(existingCookies, cookiesToSet);

      emitCookieSizeWarning(cookiesToSet, {
        logger: options.logger,
        warningThresholdBytes: options.warningThresholdBytes,
        singleCookieWarningBytes: options.singleCookieWarningBytes,
      });

      const normalizedWrites: NormalizedCookieToSet[] = cookiesToSet.map(
        ({ name, value, options: itemOptions = {} }) => ({
          name,
          value,
          options: {
            path: basePath,
            sameSite: 'lax',
            secure: isSecure,
            ...(isSunShadeDomain ? { domain: SSO_DOMAIN } : {}),
            ...options.cookieOptions,
            ...itemOptions,
          },
        })
      );

      const deletions = buildOrphanedChunkDeletions(orphanedNames, {
        isSunShadeDomain,
        isSecure,
        path: basePath,
      });

      const allCookiesToWrite = [...normalizedWrites, ...deletions];

      if (userSetAll) {
        await userSetAll(allCookiesToWrite, headers);
      } else {
        writeCookiesToDocument(allCookiesToWrite);
      }
    },
  };

  const {
    cookies: _ignoredCookies,
    cookieOptions: _ignoredCookieOptions,
    logger: _ignoredLogger,
    warningThresholdBytes: _ignoredWarn,
    singleCookieWarningBytes: _ignoredSingleWarn,
    ...restOptions
  } = options;

  return createSSRBrowserClient<Database, SchemaName>(
    resolvedUrl ?? 'http://127.0.0.1:54321',
    resolvedKey ?? 'local-anon-key-placeholder',
    {
      ...restOptions,
      cookieOptions: defaultCookieOptions,
      cookies: wrappedCookies,
    }
  );
}
