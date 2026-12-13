import React from 'react';
import { cn } from '../../utils/cn';

export type SkeletonTone = 'stone' | 'slate' | 'amber' | 'sunshade' | 'cozy';

export interface SkeletonTheme {
  /** Base placeholder color used for the low end of the shimmer gradient and static state */
  baseColor?: string;
  /** Highlight color used at the center of the shimmer gradient */
  highlightColor?: string;
}

export interface SkeletonProps {
  /** Polymorphic shape variant */
  variant?: 'text' | 'circular' | 'rectangular';
  /** Explicit width dimension */
  width?: number | string;
  /** Explicit height dimension */
  height?: number | string;
  /** Whether shimmer animation is active (default true) */
  animate?: boolean;
  /** Named color preset. Omit to use ambient CSS variables or the backward-compatible stone fallback. */
  tone?: SkeletonTone;
  /** Consumer or app-theme color overrides. Values may be hex, rgba(), or CSS variable references. */
  theme?: SkeletonTheme;
  /** Additional classes */
  className?: string;
  /** Inline style overrides */
  style?: React.CSSProperties;
  /** Testing identifier */
  testID?: string;
}

const VARIANT_CLASSES = {
  text: 'rounded-md h-4 w-full my-1',
  circular: 'rounded-full shrink-0',
  rectangular: 'rounded-xl w-full',
};

export const DEFAULT_SKELETON_THEME: Required<SkeletonTheme> = {
  baseColor: 'rgba(41, 37, 36, 0.6)',
  highlightColor: 'rgba(68, 64, 60, 0.4)',
};

export const SKELETON_TONE_THEMES: Record<SkeletonTone, Required<SkeletonTheme>> = {
  stone: DEFAULT_SKELETON_THEME,
  slate: {
    baseColor: 'rgba(30, 41, 59, 0.68)',
    highlightColor: 'rgba(100, 116, 139, 0.42)',
  },
  amber: {
    baseColor: 'rgba(69, 39, 10, 0.62)',
    highlightColor: 'rgba(245, 158, 11, 0.30)',
  },
  sunshade: {
    baseColor: 'rgba(67, 20, 7, 0.62)',
    highlightColor: 'rgba(204, 85, 0, 0.34)',
  },
  cozy: {
    baseColor: 'rgba(41, 30, 22, 0.66)',
    highlightColor: 'rgba(217, 119, 6, 0.30)',
  },
};

type SkeletonCssProperties = React.CSSProperties & {
  '--canopy-skeleton-base'?: string;
  '--canopy-skeleton-highlight'?: string;
};

/**
 * Skeleton - Polymorphic shimmer placeholder primitive for @digitalcanopy/ui.
 *
 * Color resolution is intentionally dynamic:
 * 1. explicit `theme`/`style` overrides,
 * 2. optional named `tone` preset,
 * 3. consumer-provided `--canopy-skeleton-*` CSS variables,
 * 4. backward-compatible stone fallback.
 */
export function Skeleton({
  variant = 'rectangular',
  width,
  height,
  animate = true,
  tone,
  theme,
  className,
  style,
  testID = 'canopy-skeleton',
}: SkeletonProps) {
  const toneTheme = tone ? SKELETON_TONE_THEMES[tone] : undefined;
  const cssVariables: SkeletonCssProperties = {};

  if (toneTheme) {
    cssVariables['--canopy-skeleton-base'] = toneTheme.baseColor;
    cssVariables['--canopy-skeleton-highlight'] = toneTheme.highlightColor;
  }
  if (theme?.baseColor) {
    cssVariables['--canopy-skeleton-base'] = theme.baseColor;
  }
  if (theme?.highlightColor) {
    cssVariables['--canopy-skeleton-highlight'] = theme.highlightColor;
  }

  const inlineStyles: SkeletonCssProperties = {
    width: typeof width === 'number' ? `${width}px` : width,
    height: typeof height === 'number' ? `${height}px` : height,
    ...(animate
      ? {}
      : { backgroundColor: `var(--canopy-skeleton-base, ${DEFAULT_SKELETON_THEME.baseColor})` }),
    ...cssVariables,
    ...style,
  };

  return (
    <>
      <style>{`
        @keyframes canopy-shimmer {
          0% {
            background-position: -200% 0;
          }
          100% {
            background-position: 200% 0;
          }
        }
        .canopy-shimmer-active {
          background: linear-gradient(
            90deg,
            var(--canopy-skeleton-base, ${DEFAULT_SKELETON_THEME.baseColor}) 0%,
            var(--canopy-skeleton-highlight, ${DEFAULT_SKELETON_THEME.highlightColor}) 50%,
            var(--canopy-skeleton-base, ${DEFAULT_SKELETON_THEME.baseColor}) 100%
          );
          background-size: 200% 100%;
          animation: canopy-shimmer 1.8s infinite ease-in-out;
        }
      `}</style>
      <div
        role="status"
        aria-busy="true"
        aria-live="polite"
        data-testid={testID}
        style={inlineStyles}
        className={cn(
          'overflow-hidden select-none',
          animate && 'canopy-shimmer-active',
          VARIANT_CLASSES[variant] || VARIANT_CLASSES.rectangular,
          className
        )}
      >
        <span className="sr-only">Loading...</span>
      </div>
    </>
  );
}

export default Skeleton;
