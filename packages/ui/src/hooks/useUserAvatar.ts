'use client';

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import {
  EMPTY_AVATAR_URLS,
  DEFAULT_AVATAR_CACHE_TTL_MS,
  sanitizeAvatarUrl,
  normalizeAvatarUrls,
  isCompletePreload,
  getCachedAvatarUrls,
  getCacheWriteToken,
  setCachedAvatarUrls,
  getInFlightMap,
  fetchAvatarFromSupabase,
  type UserAvatarUrls,
  type AvatarSupabaseClientLike,
  type AvatarFetcher,
  type AvatarCacheSource,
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
  type AvatarFetcher,
  type AvatarCacheSource,
} from './avatarCache';

export interface UseUserAvatarOptions {
  /** Optional Supabase client override (defaults to configured client or lazy @digitalcanopy/supabase). */
  supabaseClient?: AvatarSupabaseClientLike;
  /** Optional custom fetcher override (useful for API routes or testing). */
  fetcher?: AvatarFetcher;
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
  /** True while fetching with no cached entry or preloaded URLs available yet. */
  isLoading: boolean;
  /** Error message if the fetch failed, or null. */
  error: string | null;
  /** Force a fresh fetch bypassing the in-memory cache. */
  refetch: () => Promise<void>;
}

interface ScopedAvatarState {
  userId: string;
  sourceKey: AvatarCacheSource;
  urls: UserAvatarUrls;
  hasFetched: boolean;
  isLoading: boolean;
  error: string | null;
}

/**
 * React hook for consuming pre-rendered WebP avatar & habitat landscape URLs
 * from the in-memory cache or Supabase (`hub.user_avatar_renders`).
 *
 * Features:
 * - Zero canvas dependencies or raw layer assets.
 * - Source-scoped bounded TTL cache + in-flight request deduplication across mounted cards.
 * - Safe partial preloads: displays preloaded fields immediately while hydrating omitted fields
 *   in the background without poisoning the shared cache.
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

  // Extract primitive preload fields so inline object literals never cause render loops
  const initChip = sanitizeAvatarUrl(initialUrls?.chip);
  const initProfile = sanitizeAvatarUrl(initialUrls?.profile);
  const initLandscape = sanitizeAvatarUrl(initialUrls?.landscape);
  const initUpdatedAt =
    typeof initialUrls?.updatedAt === 'string' && initialUrls.updatedAt.trim()
      ? initialUrls.updatedAt
      : null;
  const hasAnyPreload = Boolean(initChip || initProfile || initLandscape);
  const preloadIsComplete = isCompletePreload(initialUrls);

  const preloadUrls = useMemo<UserAvatarUrls>(() => {
    if (!hasAnyPreload && !preloadIsComplete) return EMPTY_AVATAR_URLS;
    return {
      chip: initChip,
      profile: initProfile,
      landscape: initLandscape,
      updatedAt: initUpdatedAt,
    };
  }, [hasAnyPreload, preloadIsComplete, initChip, initProfile, initLandscape, initUpdatedAt]);

  const source = useMemo<AvatarCacheSource>(
    () => ({ supabaseClient, fetcher }),
    [supabaseClient, fetcher]
  );

  const cachedForUser = trimmedId ? getCachedAvatarUrls(trimmedId, source) : null;

  const [state, setState] = useState<ScopedAvatarState>(() => ({
    userId: trimmedId,
    sourceKey: source,
    urls: cachedForUser ?? (hasAnyPreload ? preloadUrls : EMPTY_AVATAR_URLS),
    hasFetched: Boolean(cachedForUser),
    isLoading: Boolean(enabled && trimmedId && !cachedForUser && !hasAnyPreload && !preloadIsComplete),
    error: null,
  }));

  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const activeUserIdRef = useRef(trimmedId);
  activeUserIdRef.current = trimmedId;
  const activeSourceRef = useRef(source);
  activeSourceRef.current = source;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadAvatar = useCallback(
    async (bypassCache: boolean, silentBackground: boolean): Promise<void> => {
      if (!trimmedId || !enabled) {
        return;
      }

      const seq = ++requestSeqRef.current;

      if (!bypassCache) {
        const cached = getCachedAvatarUrls(trimmedId, source);
        if (cached) {
          if (
            mountedRef.current &&
            activeUserIdRef.current === trimmedId &&
            activeSourceRef.current === source
          ) {
            setState({
              userId: trimmedId,
              sourceKey: source,
              urls: cached,
              hasFetched: true,
              isLoading: false,
              error: null,
            });
          }
          return;
        }
      }

      if (
        mountedRef.current &&
        activeUserIdRef.current === trimmedId &&
        activeSourceRef.current === source
      ) {
        setState((prev) => {
          const sameContext = prev.userId === trimmedId && prev.sourceKey === source;
          const fallbackUrls = sameContext
            ? prev.urls
            : hasAnyPreload
              ? preloadUrls
              : EMPTY_AVATAR_URLS;
          return {
            userId: trimmedId,
            sourceKey: source,
            urls: fallbackUrls,
            hasFetched: sameContext ? prev.hasFetched : false,
            isLoading: silentBackground ? false : !bypassCache,
            error: null,
          };
        });
      }

      const targetInFlightMap = !bypassCache ? getInFlightMap(source) : null;
      let request = targetInFlightMap?.get(trimmedId);

      if (!request) {
        const writeToken = getCacheWriteToken(trimmedId, source);
        request = (async () => {
          const result = source.fetcher
            ? normalizeAvatarUrls(await source.fetcher(trimmedId))
            : await fetchAvatarFromSupabase(trimmedId, source.supabaseClient);
          setCachedAvatarUrls(trimmedId, result, cacheTtlMs, source, writeToken);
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
        if (
          mountedRef.current &&
          activeUserIdRef.current === trimmedId &&
          activeSourceRef.current === source &&
          requestSeqRef.current === seq
        ) {
          setState({
            userId: trimmedId,
            sourceKey: source,
            urls: resolved,
            hasFetched: true,
            isLoading: false,
            error: null,
          });
        }
      } catch (err: unknown) {
        if (
          mountedRef.current &&
          activeUserIdRef.current === trimmedId &&
          activeSourceRef.current === source &&
          requestSeqRef.current === seq
        ) {
          const msg = err instanceof Error ? err.message : 'Unable to load user avatar.';
          setState((prev) => {
            const sameContext = prev.userId === trimmedId && prev.sourceKey === source;
            return {
              userId: trimmedId,
              sourceKey: source,
              urls: sameContext ? prev.urls : hasAnyPreload ? preloadUrls : EMPTY_AVATAR_URLS,
              hasFetched: sameContext ? prev.hasFetched : false,
              isLoading: false,
              error: msg,
            };
          });
        }
      }
    },
    [trimmedId, enabled, cacheTtlMs, source, hasAnyPreload, preloadUrls]
  );

  useEffect(() => {
    if (!trimmedId || !enabled) {
      return;
    }

    const cached = getCachedAvatarUrls(trimmedId, source);
    if (cached) {
      setState({
        userId: trimmedId,
        sourceKey: source,
        urls: cached,
        hasFetched: true,
        isLoading: false,
        error: null,
      });
      return;
    }

    // Complete preload satisfies all fields without needing a network request
    if (preloadIsComplete) {
      setCachedAvatarUrls(trimmedId, preloadUrls, cacheTtlMs, source);
      return;
    }

    // Partial preload displays immediately (silentBackground = true) while hydrating missing fields
    void loadAvatar(false, hasAnyPreload);
  }, [trimmedId, enabled, source, preloadIsComplete, hasAnyPreload, preloadUrls, cacheTtlMs, loadAvatar]);

  useEffect(() => {
    if (!revalidateOnFocus || !trimmedId || !enabled || typeof window === 'undefined') {
      return;
    }

    const handleFocus = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        return;
      }
      void loadAvatar(true, true);
    };

    window.addEventListener('focus', handleFocus);
    document.addEventListener('visibilitychange', handleFocus);
    return () => {
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('visibilitychange', handleFocus);
    };
  }, [revalidateOnFocus, trimmedId, enabled, loadAvatar]);

  const refetch = useCallback(async () => {
    await loadAvatar(true, false);
  }, [loadAvatar]);

  // Derive scoped output synchronously so navigating between users or disabling fetching
  // NEVER leaks the previous user's avatar or error, and inline initialUrls never loop.
  const stateMatchesCurrent = state.userId === trimmedId && state.sourceKey === source;

  let resolvedUrls: UserAvatarUrls;
  let resolvedLoading: boolean;
  let resolvedError: string | null;

  if (!trimmedId) {
    resolvedUrls = hasAnyPreload ? preloadUrls : EMPTY_AVATAR_URLS;
    resolvedLoading = false;
    resolvedError = null;
  } else if (!enabled) {
    resolvedUrls =
      cachedForUser ??
      (stateMatchesCurrent && state.hasFetched
        ? state.urls
        : hasAnyPreload
          ? preloadUrls
          : EMPTY_AVATAR_URLS);
    resolvedLoading = false;
    resolvedError = null;
  } else if (stateMatchesCurrent) {
    // Merge preloaded values if fetch hasn't completed yet
    resolvedUrls = state.hasFetched
      ? state.urls
      : cachedForUser ?? (hasAnyPreload ? preloadUrls : state.urls);
    resolvedLoading = state.isLoading && !cachedForUser && !hasAnyPreload && !preloadIsComplete;
    resolvedError = state.error;
  } else {
    resolvedUrls = cachedForUser ?? (hasAnyPreload ? preloadUrls : EMPTY_AVATAR_URLS);
    resolvedLoading = !cachedForUser && !hasAnyPreload && !preloadIsComplete;
    resolvedError = null;
  }

  return {
    urls: resolvedUrls,
    chipUrl: resolvedUrls.chip,
    profileUrl: resolvedUrls.profile,
    landscapeUrl: resolvedUrls.landscape,
    isLoading: resolvedLoading,
    error: resolvedError,
    refetch,
  };
}

export default useUserAvatar;
