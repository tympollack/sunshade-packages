import React from 'react';
import { cn } from '../utils/cn';

export interface FooterLink {
  label: string;
  href: string;
  external?: boolean;
}

export interface SiteFooterTheme {
  /** Primary brand/focus accent color */
  accentColor?: string;
  /** Footer background color */
  surfaceColor?: string;
  /** Primary heading/text color */
  textColor?: string;
  /** Body/tagline color */
  mutedColor?: string;
  /** Metadata/legal secondary text color */
  secondaryMutedColor?: string;
  /** Default link color */
  linkColor?: string;
  /** Link hover color */
  linkHoverColor?: string;
  /** Link color when it belongs to the active origin */
  activeLinkColor?: string;
  /** Horizontal divider/border color */
  dividerColor?: string;
}

export interface SiteFooterProps {
  /** Highlights or omits target="_blank" for links matching the active site origin */
  currentOrigin?: string;
  /** Optional tagline override under the brand mark */
  tagline?: string;
  /** Optional location line (defaults to "Cincinnati, OH") */
  location?: string;
  /** Optional disclosure string in the bottom legal bar (e.g. "Public aggregate data only.") */
  disclosureNote?: string;
  /** Optional override or additions to the Ecosystem link column */
  ecosystemLinks?: FooterLink[];
  /** Optional override or additions to the Legal & Connect column */
  legalLinks?: FooterLink[];
  /** Optional social/code links (GitHub, Bluesky, X, Substack, etc.) */
  socialLinks?: FooterLink[];
  /** Optional brand mark ReactNode; falls back to crisp text wordmark */
  brandMark?: React.ReactNode;
  /** Baseline visual surface variant (defaults to "dark") */
  variant?: 'dark' | 'light' | 'custom';
  /** Partial theme overrides. Values may be hex, rgba(), or CSS variable references. */
  theme?: SiteFooterTheme;
  /** Copyright holder override (defaults to SunShade Systems, LLC) */
  copyrightHolder?: string;
  /** Copyright year override (defaults to new Date().getFullYear()) */
  copyrightYear?: number;
  className?: string;
  style?: React.CSSProperties;
}

export const DEFAULT_ECOSYSTEM_LINKS: FooterLink[] = [
  { label: 'The Digital Canopy', href: 'https://www.sunshade.icu' },
  { label: 'SunShade Hub', href: 'https://hub.sunshade.icu' },
  { label: 'Public Tracker & Bounties', href: 'https://track.sunshade.icu' },
  { label: 'Field Infrastructure', href: 'https://madeintheshade.wtf' },
  { label: 'Documentation', href: 'https://docs.sunshade.icu' },
];

export const DEFAULT_LEGAL_LINKS: FooterLink[] = [
  { label: 'Privacy Policy', href: 'https://sunshade.icu/privacy' },
  { label: 'EULA & Terms', href: 'https://sunshade.icu/eula' },
];

export const SITE_FOOTER_THEMES: Record<'dark' | 'light', Required<SiteFooterTheme>> = {
  dark: {
    accentColor: '#CC5500',
    surfaceColor: '#111111',
    textColor: '#F9F9F9',
    mutedColor: '#d4d4d4',
    secondaryMutedColor: '#a3a3a3',
    linkColor: '#d4d4d4',
    linkHoverColor: '#ffffff',
    activeLinkColor: '#ffffff',
    dividerColor: 'rgba(255, 255, 255, 0.10)',
  },
  light: {
    accentColor: '#CC5500',
    surfaceColor: '#F9F9F9',
    textColor: '#1A1A1A',
    mutedColor: '#525252',
    secondaryMutedColor: '#525252',
    linkColor: '#404040',
    linkHoverColor: '#1A1A1A',
    activeLinkColor: '#1A1A1A',
    dividerColor: '#e5e5e5',
  },
};

const DEFAULT_TAGLINE =
  'Community-owned edge infrastructure, zero-extraction civic tools, and the 20-hour builder guild.';
const DEFAULT_LOCATION = 'Cincinnati, OH';
const DEFAULT_COPYRIGHT_HOLDER = 'SunShade Systems, LLC';

function normalizeOrigin(value?: string): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    return new URL(trimmed).origin.toLowerCase();
  } catch {
    return trimmed.replace(/\/+$/, '').toLowerCase();
  }
}

function getLinkOrigin(href: string): string | null {
  const trimmed = href.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  try {
    return new URL(trimmed).origin.toLowerCase();
  } catch {
    return null;
  }
}

function sanitizeLinks(links: FooterLink[] | undefined): FooterLink[] {
  if (!links || links.length === 0) return [];
  return links.filter((link) => {
    const trimmed = link.href?.trim();
    return Boolean(trimmed && trimmed !== '#' && !/^javascript:/i.test(trimmed));
  });
}

interface ResolvedLinkAttributes {
  isExternal: boolean;
  isActiveOrigin: boolean;
}

function resolveLinkAttributes(
  link: FooterLink,
  normalizedCurrentOrigin: string | null
): ResolvedLinkAttributes {
  const linkOrigin = getLinkOrigin(link.href);
  const isActiveOrigin = Boolean(
    normalizedCurrentOrigin && linkOrigin && linkOrigin === normalizedCurrentOrigin
  );

  if (link.external === true) {
    return { isExternal: true, isActiveOrigin };
  }
  if (link.external === false) {
    return { isExternal: false, isActiveOrigin };
  }

  // Only treat absolute http(s) URLs that do not match currentOrigin as external.
  const isExternal = Boolean(linkOrigin && !isActiveOrigin);
  return { isExternal, isActiveOrigin };
}

interface FooterLinkItemProps {
  link: FooterLink;
  normalizedCurrentOrigin: string | null;
}

function FooterLinkItem({ link, normalizedCurrentOrigin }: FooterLinkItemProps) {
  const { isExternal, isActiveOrigin } = resolveLinkAttributes(link, normalizedCurrentOrigin);

  return (
    <a
      href={link.href}
      target={isExternal ? '_blank' : undefined}
      rel={isExternal ? 'noopener noreferrer' : undefined}
      data-active-origin={isActiveOrigin ? 'true' : undefined}
      className={cn(
        'canopy-site-footer-link inline-flex items-center min-h-[32px] min-w-[32px] py-1 text-sm transition-colors rounded-sm',
        'focus-visible:outline-none'
      )}
    >
      {link.label}
    </a>
  );
}

type SiteFooterCssProperties = React.CSSProperties & {
  '--canopy-footer-accent'?: string;
  '--canopy-footer-surface'?: string;
  '--canopy-footer-text'?: string;
  '--canopy-footer-muted'?: string;
  '--canopy-footer-secondary-muted'?: string;
  '--canopy-footer-link'?: string;
  '--canopy-footer-link-hover'?: string;
  '--canopy-footer-active-link'?: string;
  '--canopy-footer-divider'?: string;
};

/**
 * SiteFooter - Standardized, responsive ecosystem footer for SunShade & Digital Canopy web properties.
 * Framework-agnostic React DOM component compatible with Next.js, Vite, and static exports.
 *
 * The dark/light variants are accessible baselines, not a closed enum of visual identities.
 * Consumers can supply partial `theme` overrides or CSS variable references to align the footer
 * with their product-specific design system without replacing the shared structure or safety logic.
 */
export function SiteFooter({
  currentOrigin,
  tagline = DEFAULT_TAGLINE,
  location = DEFAULT_LOCATION,
  disclosureNote,
  ecosystemLinks = DEFAULT_ECOSYSTEM_LINKS,
  legalLinks = DEFAULT_LEGAL_LINKS,
  socialLinks,
  brandMark,
  variant = 'dark',
  theme,
  copyrightHolder = DEFAULT_COPYRIGHT_HOLDER,
  copyrightYear,
  className,
  style,
}: SiteFooterProps) {
  const baselineTheme = variant === 'light' ? SITE_FOOTER_THEMES.light : SITE_FOOTER_THEMES.dark;
  const resolvedTheme: Required<SiteFooterTheme> = {
    accentColor: theme?.accentColor ?? baselineTheme.accentColor,
    surfaceColor: theme?.surfaceColor ?? baselineTheme.surfaceColor,
    textColor: theme?.textColor ?? baselineTheme.textColor,
    mutedColor: theme?.mutedColor ?? baselineTheme.mutedColor,
    secondaryMutedColor: theme?.secondaryMutedColor ?? baselineTheme.secondaryMutedColor,
    linkColor: theme?.linkColor ?? baselineTheme.linkColor,
    linkHoverColor: theme?.linkHoverColor ?? baselineTheme.linkHoverColor,
    activeLinkColor: theme?.activeLinkColor ?? baselineTheme.activeLinkColor,
    dividerColor: theme?.dividerColor ?? baselineTheme.dividerColor,
  };
  const resolvedYear = copyrightYear ?? new Date().getFullYear();
  const normalizedCurrentOrigin = normalizeOrigin(currentOrigin);

  const safeEcosystemLinks = sanitizeLinks(ecosystemLinks);
  const safeLegalLinks = sanitizeLinks(legalLinks);
  const safeSocialLinks = sanitizeLinks(socialLinks);

  const footerStyle: SiteFooterCssProperties = {
    '--canopy-footer-accent': resolvedTheme.accentColor,
    '--canopy-footer-surface': resolvedTheme.surfaceColor,
    '--canopy-footer-text': resolvedTheme.textColor,
    '--canopy-footer-muted': resolvedTheme.mutedColor,
    '--canopy-footer-secondary-muted': resolvedTheme.secondaryMutedColor,
    '--canopy-footer-link': resolvedTheme.linkColor,
    '--canopy-footer-link-hover': resolvedTheme.linkHoverColor,
    '--canopy-footer-active-link': resolvedTheme.activeLinkColor,
    '--canopy-footer-divider': resolvedTheme.dividerColor,
    backgroundColor: 'var(--canopy-footer-surface)',
    color: 'var(--canopy-footer-text)',
    borderTopColor: 'var(--canopy-footer-divider)',
    ...style,
  };

  const mutedStyle: React.CSSProperties = { color: 'var(--canopy-footer-muted)' };
  const secondaryMutedStyle: React.CSSProperties = {
    color: 'var(--canopy-footer-secondary-muted)',
  };
  const dividerStyle: React.CSSProperties = { borderTopColor: 'var(--canopy-footer-divider)' };

  return (
    <footer
      role="contentinfo"
      style={footerStyle}
      className={cn('canopy-site-footer w-full overflow-x-hidden border-t', className)}
    >
      <style>{`
        .canopy-site-footer-link {
          color: var(--canopy-footer-link);
          text-decoration: none;
        }
        .canopy-site-footer-link:hover {
          color: var(--canopy-footer-link-hover);
        }
        .canopy-site-footer-link:focus-visible {
          outline: 2px solid #CC5500;
          outline-color: var(--canopy-footer-accent);
          outline-offset: 2px;
        }
        .canopy-site-footer-link[data-active-origin='true'] {
          color: var(--canopy-footer-active-link);
          font-weight: 500;
        }
      `}</style>
      <div className="mx-auto w-full max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
          {/* Column 1 — Brand */}
          <div className="min-w-0 space-y-3">
            {brandMark ? (
              <div>{brandMark}</div>
            ) : (
              <div className="text-xl font-bold tracking-tight">
                <span>SunShade </span>
                <span style={{ color: 'var(--canopy-footer-accent)' }}>Systems</span>
              </div>
            )}
            {tagline ? (
              <p className="max-w-sm text-sm leading-relaxed break-words" style={mutedStyle}>
                {tagline}
              </p>
            ) : null}
            {location ? (
              <p className="text-xs font-medium tracking-wide" style={secondaryMutedStyle}>
                {location}
              </p>
            ) : null}
          </div>

          {/* Column 2 — Ecosystem */}
          <nav aria-label="Ecosystem" className="min-w-0">
            <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider">
              Ecosystem
            </h2>
            <ul className="space-y-1">
              {safeEcosystemLinks.map((link) => (
                <li key={`${link.label}:${link.href}`}>
                  <FooterLinkItem
                    link={link}
                    normalizedCurrentOrigin={normalizedCurrentOrigin}
                  />
                </li>
              ))}
            </ul>
          </nav>

          {/* Column 3 — Legal & Trust */}
          <div className="min-w-0">
            <nav aria-label="Legal and Trust">
              <h2 className="mb-3 text-xs font-semibold uppercase tracking-wider">
                Legal &amp; Trust
              </h2>
              <ul className="space-y-1">
                {safeLegalLinks.map((link) => (
                  <li key={`${link.label}:${link.href}`}>
                    <FooterLinkItem
                      link={link}
                      normalizedCurrentOrigin={normalizedCurrentOrigin}
                    />
                  </li>
                ))}
              </ul>
            </nav>

            {safeSocialLinks.length > 0 ? (
              <nav
                aria-label="Social links"
                className="mt-4 border-t pt-4"
                style={dividerStyle}
              >
                <ul className="flex flex-wrap gap-x-4 gap-y-1">
                  {safeSocialLinks.map((link) => (
                    <li key={`${link.label}:${link.href}`}>
                      <FooterLinkItem
                        link={link}
                        normalizedCurrentOrigin={normalizedCurrentOrigin}
                      />
                    </li>
                  ))}
                </ul>
              </nav>
            ) : null}
          </div>
        </div>

        {/* Bottom Legal Bar */}
        <div
          className="mt-10 border-t pt-6 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3"
          style={dividerStyle}
        >
          <p className="text-xs" style={secondaryMutedStyle}>
            &copy; {resolvedYear} {copyrightHolder}. All rights reserved.
          </p>
          {disclosureNote ? (
            <p className="text-xs" style={secondaryMutedStyle}>
              {disclosureNote}
            </p>
          ) : null}
        </div>
      </div>
    </footer>
  );
}

export default SiteFooter;
