/**
 * Pre-rendered flattened WebP URLs produced by the Avatar Studio edge pipeline
 * and exposed publicly via the `hub.user_avatar_renders` security-barrier view.
 */
export interface UserAvatarUrls {
  /** 128×128 pre-rendered WebP avatar chip URL (or null if none rendered yet). */
  chip: string | null;
  /** 512×512 pre-rendered WebP profile image URL. */
  profile: string | null;
  /** 1920×1080 pre-rendered WebP habitat landscape URL. */
  landscape: string | null;
  /** ISO timestamp of the latest render update. */
  updatedAt: string | null;
}

export interface AvatarRenderRow {
  user_id?: string;
  render_chip_url?: string | null;
  render_profile_url?: string | null;
  render_landscape_url?: string | null;
  updated_at?: string | null;
}

/**
 * Minimal structural subset of a Supabase client required to read
 * `hub.user_avatar_renders`. Decouples consumers from a specific client version.
 */
export interface AvatarSupabaseClientLike {
  schema: (schema: string) => {
    from: (table: string) => {
      select: (columns: string) => {
        eq: (column: string, value: string) => {
          maybeSingle: () => Promise<{
            data: AvatarRenderRow | null;
            error: { message: string } | null;
          }>;
        };
      };
    };
  };
}

export type AvatarFetcher = (userId: string) => Promise<UserAvatarUrls | null>;

export interface AvatarCacheSource {
  supabaseClient?: AvatarSupabaseClientLike;
  fetcher?: AvatarFetcher;
}

export const EMPTY_AVATAR_URLS: UserAvatarUrls = Object.freeze({
  chip: null,
  profile: null,
  landscape: null,
  updatedAt: null,
});

export const DEFAULT_AVATAR_CACHE_TTL_MS = 5 * 60 * 1000;
const MAX_CACHE_ENTRIES = 500;

interface CacheEntry {
  urls: UserAvatarUrls;
  expiresAt: number;
  epoch: number;
}

interface SourceStore {
  cache: Map<string, CacheEntry>;
  inFlight: Map<string, Promise<UserAvatarUrls>>;
}

function createSourceStore(): SourceStore {
  return {
    cache: new Map(),
    inFlight: new Map(),
  };
}

let defaultStore: SourceStore = createSourceStore();
const clientStores = new WeakMap<AvatarSupabaseClientLike, SourceStore>();
const fetcherStores = new WeakMap<AvatarFetcher, SourceStore>();

let nextEpoch = 0;
let globalCacheEpoch = 0;
let defaultClientGen = 0;
const invalidatedUserEpochs = new Map<string, number>();
let configuredClient: AvatarSupabaseClientLike | null = null;

function getSourceStore(source?: AvatarCacheSource): SourceStore {
  if (source?.fetcher) {
    let store = fetcherStores.get(source.fetcher);
    if (!store) {
      store = createSourceStore();
      fetcherStores.set(source.fetcher, store);
    }
    return store;
  }

  if (source?.supabaseClient) {
    let store = clientStores.get(source.supabaseClient);
    if (!store) {
      store = createSourceStore();
      clientStores.set(source.supabaseClient, store);
    }
    return store;
  }

  return defaultStore;
}

/**
 * Validates and normalizes an avatar render URL.
 * Accepts https/http URLs and raster data URLs (WebP/PNG), rejecting empty strings or unsafe schemes.
 */
export function sanitizeAvatarUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('data:image/webp;base64,') ||
    trimmed.startsWith('data:image/png;base64,')
  ) {
    return trimmed;
  }

  return null;
}

export function normalizeAvatarUrls(partial?: Partial<UserAvatarUrls> | null): UserAvatarUrls {
  if (!partial) return EMPTY_AVATAR_URLS;
  return {
    chip: sanitizeAvatarUrl(partial.chip),
    profile: sanitizeAvatarUrl(partial.profile),
    landscape: sanitizeAvatarUrl(partial.landscape),
    updatedAt: typeof partial.updatedAt === 'string' && partial.updatedAt.trim() ? partial.updatedAt : null,
  };
}

export function isCompletePreload(partial?: Partial<UserAvatarUrls> | null): boolean {
  if (!partial) return false;
  return 'chip' in partial && 'profile' in partial && 'landscape' in partial;
}

export function mapRowToAvatarUrls(row: AvatarRenderRow | null | undefined): UserAvatarUrls {
  if (!row) return EMPTY_AVATAR_URLS;
  return {
    chip: sanitizeAvatarUrl(row.render_chip_url),
    profile: sanitizeAvatarUrl(row.render_profile_url),
    landscape: sanitizeAvatarUrl(row.render_landscape_url),
    updatedAt: typeof row.updated_at === 'string' && row.updated_at.trim() ? row.updated_at : null,
  };
}

export function getCachedAvatarUrls(
  userId: string,
  source?: AvatarCacheSource
): UserAvatarUrls | null {
  const store = getSourceStore(source);
  const entry = store.cache.get(userId);
  if (!entry) return null;

  const minEpoch = Math.max(globalCacheEpoch, invalidatedUserEpochs.get(userId) ?? 0);
  if (entry.epoch < minEpoch || Date.now() > entry.expiresAt) {
    store.cache.delete(userId);
    return null;
  }
  return entry.urls;
}

export function getCacheWriteToken(userId: string, source?: AvatarCacheSource): {
  store: SourceStore;
  epoch: number;
  clientGen: number;
} {
  return {
    store: getSourceStore(source),
    epoch: Math.max(globalCacheEpoch, invalidatedUserEpochs.get(userId) ?? 0),
    clientGen: defaultClientGen,
  };
}

export function setCachedAvatarUrls(
  userId: string,
  urls: UserAvatarUrls,
  ttlMs: number,
  source?: AvatarCacheSource,
  writeToken?: { store: SourceStore; epoch: number; clientGen: number }
): void {
  if (ttlMs <= 0) return;
  const currentEpoch = Math.max(globalCacheEpoch, invalidatedUserEpochs.get(userId) ?? 0);
  const store = getSourceStore(source);
  if (writeToken) {
    if (writeToken.store !== store || writeToken.epoch < currentEpoch) {
      return;
    }
    if (!source?.fetcher && !source?.supabaseClient && writeToken.clientGen !== defaultClientGen) {
      return;
    }
  }
  if (store.cache.size >= MAX_CACHE_ENTRIES && !store.cache.has(userId)) {
    const oldestKey = store.cache.keys().next().value;
    if (oldestKey !== undefined) {
      store.cache.delete(oldestKey);
    }
  }
  store.cache.set(userId, {
    urls,
    expiresAt: Date.now() + ttlMs,
    epoch: currentEpoch,
  });
}

export function getInFlightMap(
  source?: AvatarCacheSource
): Map<string, Promise<UserAvatarUrls>> {
  return getSourceStore(source).inFlight;
}

/**
 * Registers a default Supabase client for `useUserAvatar` across the host application.
 * Clears the default cache and in-flight requests whenever the registered client changes
 * so newly mounted consumers do not receive stale renders from the prior client.
 */
export function configureAvatarClient(client: AvatarSupabaseClientLike | null): void {
  if (configuredClient === client) return;
  configuredClient = client;
  defaultClientGen += 1;
  defaultStore = createSourceStore();
}

/**
 * Clears cached avatar URLs for a specific user (across all data sources),
 * or flushes the entire cache when omitted.
 */
export function invalidateUserAvatarCache(userId?: string, source?: AvatarCacheSource): void {
  if (source) {
    const store = getSourceStore(source);
    if (userId) {
      store.cache.delete(userId);
      store.inFlight.delete(userId);
    } else {
      store.cache.clear();
      store.inFlight.clear();
    }
    return;
  }

  if (userId) {
    defaultStore.cache.delete(userId);
    defaultStore.inFlight.delete(userId);
    invalidatedUserEpochs.set(userId, ++nextEpoch);
  } else {
    globalCacheEpoch = ++nextEpoch;
    invalidatedUserEpochs.clear();
    defaultStore.cache.clear();
    defaultStore.inFlight.clear();
  }
}

/**
 * Pre-populates the client cache (e.g., from SSR props or batch queries) so
 * downstream AvatarChip/AvatarLandscape components render with zero extra fetches.
 */
export function primeUserAvatarCache(
  userId: string,
  urls: Partial<UserAvatarUrls>,
  ttlMs: number = DEFAULT_AVATAR_CACHE_TTL_MS,
  source?: AvatarCacheSource
): void {
  if (!userId) return;
  setCachedAvatarUrls(userId, normalizeAvatarUrls(urls), ttlMs, source);
}

async function resolveDefaultSupabaseClient(): Promise<AvatarSupabaseClientLike | null> {
  if (configuredClient) return configuredClient;

  try {
    const mod = await import('@digitalcanopy/supabase');
    if (mod && mod.supabase && typeof (mod.supabase as unknown as AvatarSupabaseClientLike).schema === 'function') {
      return mod.supabase as unknown as AvatarSupabaseClientLike;
    }
  } catch {
    // @digitalcanopy/supabase is optional or missing env vars in non-Next environments
  }

  return null;
}

export async function fetchAvatarFromSupabase(
  userId: string,
  overrideClient?: AvatarSupabaseClientLike
): Promise<UserAvatarUrls> {
  const client = overrideClient ?? (await resolveDefaultSupabaseClient());
  if (!client) {
    throw new Error('No Supabase client available to load user avatar renders.');
  }

  const { data, error } = await client
    .schema('hub')
    .from('user_avatar_renders')
    .select('user_id, render_chip_url, render_profile_url, render_landscape_url, updated_at')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    throw new Error(error.message || 'Failed to fetch user avatar renders.');
  }

  return mapRowToAvatarUrls(data);
}
