'use client';

import { useState, useEffect, useCallback, useRef } from 'react';
import {
  EMPTY_AVATAR_URLS,
  DEFAULT_AVATAR_CACHE_TTL_MS,
  normalizeAvatarUrls,
  getCachedAvatarUrls,
  setCachedAvatarUrls,
  getInFlightMap,
  fetchAvatarFromSupabase,
  type UserAvatarUrls,
  type AvatarSupabaseClientLike,
} from './avatarCache';

export {
  EMPTY_AVATAR_URLS,
  sanitizeAvatarUrl,
  configureAvatarClient,
  invalidateUserAvatarCache,
  primeUserAvatarCache,
  type UserAvatarUrls,
  type AvatarRenderRow,
  type AvatarSupabaseClientLike,
} from './avatarCache';

export interface UseUserAvatarOptions {
  /** Optional Supabase client override (defaults to configured client or lazy @digitalcanopy/supabase). */
  supabaseClient?: AvatarSupabaseClientLike;
  /** Optional custom fetcher override (useful for API routes or testing). */
  fetcher?: (userId: string) => Promise<UserAvatarUrls | null>;
  /** In-memory cache TTL in milliseconds (default: 5 minutes). */
  cacheTtlMs?: number;
  /** Disable network fetching when false (default: true). */
  enabled?: boolean;
  /** Optional preloaded/SSR URLs to hydrate immediately without a loading flash. */
  initialUrls?: Partial<UserAvatarUrls> | null;
  /** Re-fetch in the background when the browser tab regains focus (default: false). */
  revalidateOnFocus?: boolean;
}

export interface UseUserAvatarResult {
  /** All pre-rendered WebP URLs for the user. */
  urls: UserAvatarUrls;
  /** Convenience alias for `urls.chip` (128×128 WebP). */
  chipUrl: string | null;
  /** Convenience alias for `urls.profile` (512×512 WebP). */
  profileUrl: string | null;
  /** Convenience alias for `urls.landscape` (1920×1080 WebP). */
  landscapeUrl: string | null;
  /** True while fetching with no cached entry available yet. */
  isLoading: boolean;
  /** Error message if the fetch failed, or null. */
  error: string | null;
  /** Force a fresh fetch bypassing the in-memory cache. */
  refetch: () => Promise<void>;
}

/**
 * React hook for consuming pre-rendered WebP avatar & habitat landscape URLs
 * from the in-memory cache or Supabase (`hub.user_avatar_renders`).
 *
 * Features:
 * - Zero canvas dependencies or raw layer assets.
 * - Bounded in-memory TTL cache + in-flight request deduplication across mounted cards.
 * - Optional focus revalidation so avatars edited in avatar.sunshade.icu sync seamlessly.
 */
export function useUserAvatar(
  userId: string | null | undefined,
  options: UseUserAvatarOptions = {}
): UseUserAvatarResult {
  const {
    supabaseClient,
    fetcher,
    cacheTtlMs = DEFAULT_AVATAR_CACHE_TTL_MS,
    enabled = true,
    initialUrls,
    revalidateOnFocus = false,
  } = options;

  const trimmedId = typeof userId === 'string' ? userId.trim() : '';
  const hasInitial = Boolean(
    initialUrls && (initialUrls.chip || initialUrls.profile || initialUrls.landscape)
  );

  const [urls, setUrls] = useState<UserAvatarUrls>(() => {
    if (!trimmedId) return hasInitial ? normalizeAvatarUrls(initialUrls) : EMPTY_AVATAR_URLS;
    const cached = getCachedAvatarUrls(trimmedId);
    if (cached) return cached;
    if (hasInitial) return normalizeAvatarUrls(initialUrls);
    return EMPTY_AVATAR_URLS;
  });

  const [isLoading, setIsLoading] = useState<boolean>(() => {
    if (!enabled || !trimmedId) return false;
    if (getCachedAvatarUrls(trimmedId)) return false;
    return !hasInitial;
  });

  const [error, setError] = useState<string | null>(null);

  const fetcherRef = useRef(fetcher);
  fetcherRef.current = fetcher;

  const clientRef = useRef(supabaseClient);
  clientRef.current = supabaseClient;

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const activeUserIdRef = useRef(trimmedId);
  activeUserIdRef.current = trimmedId;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadAvatar = useCallback(
    async (bypassCache: boolean): Promise<void> => {
      if (!trimmedId || !enabled) {
        if (mountedRef.current) {
          setIsLoading(false);
        }
        return;
      }

      const seq = ++requestSeqRef.current;

      if (!bypassCache) {
        const cached = getCachedAvatarUrls(trimmedId);
        if (cached) {
          if (mountedRef.current && activeUserIdRef.current === trimmedId) {
            setUrls(cached);
            setError(null);
            setIsLoading(false);
          }
          return;
        }
      }

      if (mountedRef.current && activeUserIdRef.current === trimmedId) {
        setError(null);
        if (!bypassCache) {
          setIsLoading(true);
        }
      }

      const activeClient = clientRef.current;
      const targetInFlightMap = !bypassCache && !fetcherRef.current ? getInFlightMap(activeClient) : null;
      let request = targetInFlightMap?.get(trimmedId);

      if (!request) {
        request = (async () => {
          const customFetcher = fetcherRef.current;
          const result = customFetcher
            ? normalizeAvatarUrls(await customFetcher(trimmedId))
            : await fetchAvatarFromSupabase(trimmedId, activeClient);
          setCachedAvatarUrls(trimmedId, result, cacheTtlMs);
          return result;
        })();

        if (targetInFlightMap) {
          const mapRef = targetInFlightMap;
          const reqRef = request;
          mapRef.set(trimmedId, reqRef);
          reqRef
            .finally(() => {
              if (mapRef.get(trimmedId) === reqRef) {
                mapRef.delete(trimmedId);
              }
            })
            .catch(() => {
              // Handled by caller try/catch
            });
        }
      }

      try {
        const resolved = await request;
        if (mountedRef.current && activeUserIdRef.current === trimmedId && requestSeqRef.current === seq) {
          setUrls(resolved);
          setError(null);
          setIsLoading(false);
        }
      } catch (err: unknown) {
        if (mountedRef.current && activeUserIdRef.current === trimmedId && requestSeqRef.current === seq) {
          const msg = err instanceof Error ? err.message : 'Unable to load user avatar.';
          setError(msg);
          setIsLoading(false);
        }
      }
    },
    [trimmedId, enabled, cacheTtlMs]
  );

  useEffect(() => {
    if (!trimmedId) {
      setUrls(hasInitial ? normalizeAvatarUrls(initialUrls) : EMPTY_AVATAR_URLS);
      setIsLoading(false);
      setError(null);
      return;
    }

    if (!enabled) {
      setIsLoading(false);
      return;
    }

    const cached = getCachedAvatarUrls(trimmedId);
    if (cached) {
      setUrls(cached);
      setIsLoading(false);
      setError(null);
      return;
    }

    if (hasInitial) {
      const normalized = normalizeAvatarUrls(initialUrls);
      setCachedAvatarUrls(trimmedId, normalized, cacheTtlMs);
      setUrls(normalized);
      setIsLoading(false);
      setError(null);
      return;
    }

    void loadAvatar(false);
  }, [trimmedId, enabled, hasInitial, initialUrls, cacheTtlMs, loadAvatar]);

  useEffect(() => {
    if (!revalidateOnFocus || !trimmedId || !enabled || typeof window === 'undefined') {
      return;
    }

    const handleFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      void loadAvatar(true);
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);
    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
    };
  }, [revalidateOnFocus, trimmedId, enabled, loadAvatar]);

  const refetch = useCallback(async () => {
    await loadAvatar(true);
  }, [loadAvatar]);

  return {
    urls,
    chipUrl: urls.chip,
    profileUrl: urls.profile,
    landscapeUrl: urls.landscape,
    isLoading,
    error,
    refetch,
  };
}

export default useUserAvatar;
