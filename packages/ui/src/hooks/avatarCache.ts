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
}

const avatarCache = new Map<string, CacheEntry>();
const defaultInFlight = new Map<string, Promise<UserAvatarUrls>>();
const clientInFlight = new WeakMap<AvatarSupabaseClientLike, Map<string, Promise<UserAvatarUrls>>>();
let configuredClient: AvatarSupabaseClientLike | null = null;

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

export function mapRowToAvatarUrls(row: AvatarRenderRow | null | undefined): UserAvatarUrls {
  if (!row) return EMPTY_AVATAR_URLS;
  return {
    chip: sanitizeAvatarUrl(row.render_chip_url),
    profile: sanitizeAvatarUrl(row.render_profile_url),
    landscape: sanitizeAvatarUrl(row.render_landscape_url),
    updatedAt: typeof row.updated_at === 'string' && row.updated_at.trim() ? row.updated_at : null,
  };
}

export function getCachedAvatarUrls(userId: string): UserAvatarUrls | null {
  const entry = avatarCache.get(userId);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    avatarCache.delete(userId);
    return null;
  }
  return entry.urls;
}

export function setCachedAvatarUrls(userId: string, urls: UserAvatarUrls, ttlMs: number): void {
  if (ttlMs <= 0) return;
  if (avatarCache.size >= MAX_CACHE_ENTRIES && !avatarCache.has(userId)) {
    const oldestKey = avatarCache.keys().next().value;
    if (oldestKey !== undefined) {
      avatarCache.delete(oldestKey);
    }
  }
  avatarCache.set(userId, {
    urls,
    expiresAt: Date.now() + ttlMs,
  });
}

export function getInFlightMap(
  client?: AvatarSupabaseClientLike
): Map<string, Promise<UserAvatarUrls>> {
  if (!client) return defaultInFlight;
  let map = clientInFlight.get(client);
  if (!map) {
    map = new Map();
    clientInFlight.set(client, map);
  }
  return map;
}

/**
 * Registers a default Supabase client for `useUserAvatar` across the host application.
 */
export function configureAvatarClient(client: AvatarSupabaseClientLike | null): void {
  configuredClient = client;
}

/**
 * Clears cached avatar URLs for a specific user, or flushes the entire cache when omitted.
 */
export function invalidateUserAvatarCache(userId?: string): void {
  if (userId) {
    avatarCache.delete(userId);
    defaultInFlight.delete(userId);
  } else {
    avatarCache.clear();
    defaultInFlight.clear();
  }
}

/**
 * Pre-populates the client cache (e.g., from SSR props or batch queries) so
 * downstream AvatarChip/AvatarLandscape components render with zero extra fetches.
 */
export function primeUserAvatarCache(
  userId: string,
  urls: Partial<UserAvatarUrls>,
  ttlMs: number = DEFAULT_AVATAR_CACHE_TTL_MS
): void {
  if (!userId) return;
  setCachedAvatarUrls(userId, normalizeAvatarUrls(urls), ttlMs);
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
