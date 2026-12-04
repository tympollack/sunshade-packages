'use client';

import React, { useState, useEffect, useRef } from 'react';
import { cn } from '../../utils/cn';
import { Skeleton } from '../Skeleton/Skeleton';
import {
  useUserAvatar,
  sanitizeAvatarUrl,
  type UseUserAvatarOptions,
} from '../../hooks/useUserAvatar';

export type AvatarChipSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl' | number;

const SIZE_MAP: Record<Exclude<AvatarChipSize, number>, number> = {
  xs: 24,
  sm: 32,
  md: 40,
  lg: 56,
  xl: 96,
};

export interface AvatarChipProps {
  /** User UUID to load pre-rendered WebP avatar from `hub.user_avatar_renders`. */
  userId?: string | null;
  /** Optional direct pre-rendered image URL (skips Supabase fetch when provided). */
  src?: string | null;
  /** Secondary fallback URL (e.g., legacy uploaded avatar) used when no studio render exists. */
  fallbackUrl?: string | null;
  /** Display name used for accessible alt text and initials fallback. */
  displayName?: string | null;
  /** Explicit accessible alt text override. */
  alt?: string;
  /** Preset size token or pixel number (xs=24, sm=32, md=40, lg=56, xl=96). Defaults to 'md'. */
  size?: AvatarChipSize;
  /** Pre-rendered target resolution: 'chip' (128×128 WebP, default) or 'profile' (512×512 WebP). */
  resolution?: 'chip' | 'profile';
  /** Corner geometry: 'circle' (default) or 'rounded' (squircle card). */
  shape?: 'circle' | 'rounded';
  /** Adds a subtle luminous border around the avatar container. */
  bordered?: boolean;
  /** Optional hook configuration (client override, fetcher, cache TTL, focus revalidation). */
  hookOptions?: UseUserAvatarOptions;
  /** Custom fallback node rendered when no studio or fallback image is available. */
  fallback?: React.ReactNode;
  /** Additional Tailwind classes for the outer container. */
  className?: string;
  /** Inline styles for the outer container. */
  style?: React.CSSProperties;
  /** Testing identifier. */
  testID?: string;
}

function getInitials(name?: string | null): string {
  if (!name || !name.trim()) return '?';
  const cleaned = name.trim().replace(/^@/, '');
  const parts = cleaned.split(/[\s._-]+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 1).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function resolvePixelSize(size: AvatarChipSize): number {
  if (typeof size === 'number' && Number.isFinite(size) && size > 0) {
    return Math.round(size);
  }
  return SIZE_MAP[size as Exclude<AvatarChipSize, number>] ?? SIZE_MAP.md;
}

/**
 * AvatarChip - Lightweight pre-rendered WebP avatar badge for downstream SunShade apps.
 *
 * Renders a single flattened 128×128 (or 512×512) WebP image with a smooth skeleton
 * shimmer and opacity fade-in. Contains zero canvas dependencies or raw layer PNGs.
 */
export function AvatarChip({
  userId,
  src,
  fallbackUrl,
  displayName,
  alt,
  size = 'md',
  resolution = 'chip',
  shape = 'circle',
  bordered = true,
  hookOptions,
  fallback,
  className,
  style,
  testID = 'canopy-avatar-chip',
}: AvatarChipProps) {
  const directSrc = sanitizeAvatarUrl(src);
  const safeFallbackUrl = sanitizeAvatarUrl(fallbackUrl);

  const { chipUrl, profileUrl, isLoading } = useUserAvatar(
    directSrc ? null : userId,
    hookOptions
  );

  const primaryUrl =
    directSrc ??
    (resolution === 'profile' ? profileUrl ?? chipUrl : chipUrl ?? profileUrl);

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

  const px = resolvePixelSize(size);
  const radiusClass = shape === 'rounded' ? 'rounded-2xl' : 'rounded-full';
  const fontSize = Math.max(10, Math.round(px * 0.38));
  const resolvedAlt = alt ?? (displayName ? `${displayName} avatar` : 'User avatar');

  const showSkeleton = isLoading || (Boolean(activeSrc) && !imageLoaded);
  const showFallback = !isLoading && !activeSrc;

  const handleImageError = () => {
    setImageLoaded(false);
    if (activeSrc === primaryUrl && primaryUrl) {
      setPrimaryFailed(true);
    }
    if (activeSrc === safeFallbackUrl && safeFallbackUrl) {
      setFallbackFailed(true);
    }
  };

  return (
    <div
      data-testid={testID}
      style={{
        width: px,
        height: px,
        minWidth: px,
        minHeight: px,
        ...style,
      }}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center overflow-hidden select-none bg-stone-900/90',
        radiusClass,
        bordered && 'border border-amber-400/35 shadow-sm',
        className
      )}
    >
      {showSkeleton && (
        <Skeleton
          variant={shape === 'circle' ? 'circular' : 'rectangular'}
          width={px}
          height={px}
          testID={`${testID}-skeleton`}
          className={cn('absolute inset-0', radiusClass)}
        />
      )}

      {activeSrc && (
        <img
          ref={imgRef}
          src={activeSrc}
          alt={resolvedAlt}
          width={px}
          height={px}
          loading="lazy"
          decoding="async"
          onLoad={() => setImageLoaded(true)}
          onError={handleImageError}
          data-testid={`${testID}-img`}
          className={cn(
            'h-full w-full object-cover transition-opacity duration-300 ease-out',
            imageLoaded ? 'opacity-100' : 'opacity-0'
          )}
        />
      )}

      {showFallback && (
        <div
          data-testid={`${testID}-fallback`}
          className="flex h-full w-full items-center justify-center bg-gradient-to-br from-amber-600/80 via-orange-600/80 to-stone-800 text-white font-bold tracking-tight"
          style={{ fontSize }}
          aria-label={resolvedAlt}
        >
          {fallback ?? <span>{getInitials(displayName)}</span>}
        </div>
      )}
    </div>
  );
}

export default AvatarChip;
