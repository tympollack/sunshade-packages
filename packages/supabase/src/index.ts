import type { SupabaseClient } from '@supabase/supabase-js';
import { createBrowserClient } from './browser';

export { createBrowserClient, parseDocumentCookies, type CreateBrowserClientOptions } from './browser';
export {
  createServerClient,
  createServiceClient,
  serializeSetCookie,
  applySetCookiesToHeaders,
  type CreateServerClientOptions,
  type CreateServiceClientOptions,
  type HeadersLike,
} from './server';
export {
  SSO_DOMAIN,
  AUTH_TOKEN_CHUNK_REGEX,
  AUTH_TOKEN_BASE_REGEX,
  DEFAULT_SESSION_WARNING_BYTES,
  DEFAULT_SINGLE_COOKIE_WARNING_BYTES,
  isSunShadeHostname,
  isLocalHostname,
  isDeletionCookie,
  getCookieByteLength,
  findOrphanedAuthTokenChunks,
  buildOrphanedChunkDeletions,
  emitCookieSizeWarning,
  prepareSetAllCookies,
  type CookieToSet,
  type NormalizedCookieToSet,
  type SupabaseLogger,
  type CookieByteBreakdown,
} from './cookies';

let cachedBrowserClient: SupabaseClient | null = null;

function getDefaultBrowserClient(): SupabaseClient {
  if (!cachedBrowserClient) {
    cachedBrowserClient = createBrowserClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    );
  }
  return cachedBrowserClient;
}

/**
 * Lazy default browser client singleton.
 * Defers env-var validation until first property access so SSR/server consumers
 * importing `createServerClient` from `@digitalcanopy/supabase` do not fail at import time.
 */
export const supabase: SupabaseClient = new Proxy({} as SupabaseClient, {
  get(_target, prop, receiver) {
    const client = getDefaultBrowserClient();
    const value = Reflect.get(client, prop, receiver);
    return typeof value === 'function' ? value.bind(client) : value;
  },
});
