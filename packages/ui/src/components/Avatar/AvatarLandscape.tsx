'use client';

import React, { useState, useEffect, useRef } from 'react';
import { cn } from '../../utils/cn';
import { Skeleton } from '../Skeleton/Skeleton';
import {
  useUserAvatar,
  sanitizeAvatarUrl,
  type UseUserAvatarOptions,
} from '../../hooks/useUserAvatar';

export interface AvatarLandscapeProps {
  /** User UUID to load pre-rendered 1920×1080 WebP habitat landscape for. */
  userId?: string | null;
  /** Optional direct landscape WebP URL override (skips Supabase fetch when provided). */
  src?: string | null;
  /** Optional fallback landscape URL when the user has no rendered habitat yet. */
  fallbackUrl?: string | null;
  /** Accessible alt text when `decorative` is false. */
  alt?: string;
  /** Marks the backdrop image as decorative (`alt=""`, `aria-hidden="true"`). Defaults to true. */
  decorative?: boolean;
  /** Overlays a contrast scrim so foreground stats/cards remain WCAG AA legible. Defaults to true. */
  scrim?: boolean;
  /** Layout mode: 'fill' (absolute inset-0 backdrop) or 'banner' (relative 16:9 container). Defaults to 'fill'. */
  layout?: 'fill' | 'banner';
  /** Optional hook configuration (client override, fetcher, cache TTL, focus revalidation). */
  hookOptions?: UseUserAvatarOptions;
  /** Optional foreground content rendered above the landscape and scrim. */
  children?: React.ReactNode;
  /** Additional Tailwind classes. */
  className?: string;
  /** Inline style overrides. */
  style?: React.CSSProperties;
  /** Testing identifier. */
  testID?: string;
}

/**
 * AvatarLandscape - Renders a user's pre-rendered flattened 1920×1080 WebP habitat
 * landscape as a lightweight backdrop or 16:9 banner.
 *
 * Uses a single HTTP image request with skeleton shimmer and smooth fade-in.
 * Contains zero canvas dependencies or raw layer PNGs.
 */
export function AvatarLandscape({
  userId,
  src,
  fallbackUrl,
  alt = 'User habitat landscape',
  decorative = true,
  scrim = true,
  layout = 'fill',
  hookOptions,
  children,
  className,
  style,
  testID = 'canopy-avatar-landscape',
}: AvatarLandscapeProps) {
  const directSrc = sanitizeAvatarUrl(src);
  const safeFallbackUrl = sanitizeAvatarUrl(fallbackUrl);

  const { landscapeUrl, isLoading } = useUserAvatar(
    directSrc ? null : userId,
    hookOptions
  );

  const primaryUrl = directSrc ?? landscapeUrl;
  const [primaryFailed, setPrimaryFailed] = useState(false);
  const [fallbackFailed, setFallbackFailed] = useState(false);
  const [imageLoaded, setImageLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);

  useEffect(() => {
    setPrimaryFailed(false);
  }, [primaryUrl]);

  useEffect(() => {
    setFallbackFailed(false);
  }, [safeFallbackUrl]);

  const distinctFallbackUrl =
    safeFallbackUrl && safeFallbackUrl !== primaryUrl ? safeFallbackUrl : null;

  const activeSrc =
    primaryUrl && !primaryFailed
      ? primaryUrl
      : distinctFallbackUrl && !fallbackFailed
        ? distinctFallbackUrl
        : null;

  useEffect(() => {
    if (!activeSrc) {
      setImageLoaded(false);
      return;
    }
    const img = imgRef.current;
    if (img && img.complete && img.naturalWidth > 0) {
      setImageLoaded(true);
    } else {
      setImageLoaded(false);
    }
  }, [activeSrc]);

  const handleImageError = () => {
    setImageLoaded(false);
    if (activeSrc === primaryUrl && primaryUrl) {
      setPrimaryFailed(true);
    }
    if (activeSrc === safeFallbackUrl && safeFallbackUrl) {
      setFallbackFailed(true);
    }
  };

  const showSkeleton = isLoading || (Boolean(activeSrc) && !imageLoaded);

  return (
    <div
      data-testid={testID}
      style={style}
      className={cn(
        'overflow-hidden select-none',
        layout === 'fill'
          ? 'absolute inset-0 pointer-events-none'
          : 'relative w-full aspect-video rounded-2xl',
        className
      )}
    >
      {/* Atmospheric gradient base (shown when no habitat landscape is configured yet) */}
      <div
        data-testid={`${testID}-ambient`}
        aria-hidden="true"
        className="absolute inset-0 bg-gradient-to-br from-orange-500/10 via-amber-500/5 to-stone-950/30"
      />

      {showSkeleton && (
        <Skeleton
          variant="rectangular"
          width="100%"
          height="100%"
          testID={`${testID}-skeleton`}
          className="absolute inset-0 rounded-none opacity-40"
        />
      )}

      {activeSrc && (
        <img
          ref={imgRef}
          src={activeSrc}
          alt={decorative ? '' : alt}
          aria-hidden={decorative ? true : undefined}
          loading="lazy"
          decoding="async"
          onLoad={() => setImageLoaded(true)}
          onError={handleImageError}
          data-testid={`${testID}-img`}
          className={cn(
            'absolute inset-0 h-full w-full object-cover transition-opacity duration-500 ease-out',
            imageLoaded ? 'opacity-100' : 'opacity-0'
          )}
        />
      )}

      {scrim && activeSrc && imageLoaded && (
        <div
          data-testid={`${testID}-scrim`}
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-black/75 via-black/40 to-black/20"
        />
      )}

      {children && (
        <div className="relative z-10 h-full w-full pointer-events-auto">
          {children}
        </div>
      )}
    </div>
  );
}

/** Alias for `AvatarLandscape` for consumers preferring backdrop terminology. */
export const LandscapeBackdrop = AvatarLandscape;
export type LandscapeBackdropProps = AvatarLandscapeProps;

export default AvatarLandscape;
