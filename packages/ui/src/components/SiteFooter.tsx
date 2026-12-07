import React from 'react';
import { cn } from '../utils/cn';

export interface FooterLink {
  label: string;
  href: string;
  external?: boolean;
}

export interface SiteFooterProps {
  /** Highlights or omits target="_blank" for links matching the active site origin */
  currentOrigin?: string;
  /** Optional tagline override under the SunShade brand mark */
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
  /** Visual surface variant (defaults to "dark") */
  variant?: 'dark' | 'light';
  /** Copyright year override (defaults to new Date().getFullYear()) */
  copyrightYear?: number;
  className?: string;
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

const DEFAULT_TAGLINE =
  'Community-owned edge infrastructure, zero-extraction civic tools, and the 20-hour builder guild.';
const DEFAULT_LOCATION = 'Cincinnati, OH';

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
  linkClassName: string;
  activeLinkClassName: string;
}

function FooterLinkItem({
  link,
  normalizedCurrentOrigin,
  linkClassName,
  activeLinkClassName,
}: FooterLinkItemProps) {
  const { isExternal, isActiveOrigin } = resolveLinkAttributes(link, normalizedCurrentOrigin);

  return (
    <a
      href={link.href}
      target={isExternal ? '_blank' : undefined}
      rel={isExternal ? 'noopener noreferrer' : undefined}
      data-active-origin={isActiveOrigin ? 'true' : undefined}
      className={cn(
        'inline-flex items-center min-h-[32px] min-w-[32px] py-1 text-sm transition-colors rounded-sm',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#CC5500]',
        isActiveOrigin ? activeLinkClassName : linkClassName
      )}
    >
      {link.label}
    </a>
  );
}

/**
 * SiteFooter - Standardized, responsive ecosystem footer for SunShade & Digital Canopy web properties.
 * Framework-agnostic React DOM component compatible with Next.js, Vite, and static exports.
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
  copyrightYear,
  className,
}: SiteFooterProps) {
  const isDark = variant !== 'light';
  const resolvedYear = copyrightYear ?? new Date().getFullYear();
  const normalizedCurrentOrigin = normalizeOrigin(currentOrigin);

  const safeEcosystemLinks = sanitizeLinks(ecosystemLinks);
  const safeLegalLinks = sanitizeLinks(legalLinks);
  const safeSocialLinks = sanitizeLinks(socialLinks);

  const surfaceClasses = isDark
    ? 'bg-[#111111] border-t border-white/10 text-[#F9F9F9]'
    : 'bg-[#F9F9F9] border-t border-neutral-200 text-[#1A1A1A]';

  const headingClasses = isDark ? 'text-[#F9F9F9]' : 'text-[#1A1A1A]';
  const mutedClasses = isDark ? 'text-neutral-300' : 'text-neutral-600';
  const secondaryMutedClasses = isDark ? 'text-neutral-400' : 'text-neutral-600';
  const linkClasses = isDark
    ? 'text-neutral-300 hover:text-white'
    : 'text-neutral-700 hover:text-[#1A1A1A]';
  const activeLinkClasses = isDark
    ? 'text-white font-medium'
    : 'text-[#1A1A1A] font-medium';
  const dividerClasses = isDark ? 'border-white/10' : 'border-neutral-200';

  return (
    <footer
      role="contentinfo"
      className={cn('w-full overflow-x-hidden', surfaceClasses, className)}
    >
      <div className="mx-auto w-full max-w-7xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
          {/* Column 1 — Brand */}
          <div className="min-w-0 space-y-3">
            {brandMark ? (
              <div>{brandMark}</div>
            ) : (
              <div className="text-xl font-bold tracking-tight">
                <span>SunShade </span>
                <span className="text-[#CC5500]">Systems</span>
              </div>
            )}
            {tagline ? (
              <p className={cn('max-w-sm text-sm leading-relaxed break-words', mutedClasses)}>
                {tagline}
              </p>
            ) : null}
            {location ? (
              <p className={cn('text-xs font-medium tracking-wide', secondaryMutedClasses)}>
                {location}
              </p>
            ) : null}
          </div>

          {/* Column 2 — Ecosystem */}
          <nav aria-label="Ecosystem" className="min-w-0">
            <h2 className={cn('mb-3 text-xs font-semibold uppercase tracking-wider', headingClasses)}>
              Ecosystem
            </h2>
            <ul className="space-y-1">
              {safeEcosystemLinks.map((link) => (
                <li key={`${link.label}:${link.href}`}>
                  <FooterLinkItem
                    link={link}
                    normalizedCurrentOrigin={normalizedCurrentOrigin}
                    linkClassName={linkClasses}
                    activeLinkClassName={activeLinkClasses}
                  />
                </li>
              ))}
            </ul>
          </nav>

          {/* Column 3 — Legal & Trust */}
          <div className="min-w-0">
            <nav aria-label="Legal and Trust">
              <h2
                className={cn('mb-3 text-xs font-semibold uppercase tracking-wider', headingClasses)}
              >
                Legal &amp; Trust
              </h2>
              <ul className="space-y-1">
                {safeLegalLinks.map((link) => (
                  <li key={`${link.label}:${link.href}`}>
                    <FooterLinkItem
                      link={link}
                      normalizedCurrentOrigin={normalizedCurrentOrigin}
                      linkClassName={linkClasses}
                      activeLinkClassName={activeLinkClasses}
                    />
                  </li>
                ))}
              </ul>
            </nav>

            {safeSocialLinks.length > 0 ? (
              <nav aria-label="Social links" className={cn('mt-4 border-t pt-4', dividerClasses)}>
                <ul className="flex flex-wrap gap-x-4 gap-y-1">
                  {safeSocialLinks.map((link) => (
                    <li key={`${link.label}:${link.href}`}>
                      <FooterLinkItem
                        link={link}
                        normalizedCurrentOrigin={normalizedCurrentOrigin}
                        linkClassName={linkClasses}
                        activeLinkClassName={activeLinkClasses}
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
          className={cn(
            'mt-10 border-t pt-6 flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3',
            dividerClasses
          )}
        >
          <p className={cn('text-xs', secondaryMutedClasses)}>
            &copy; {resolvedYear} SunShade Systems, LLC. All rights reserved.
          </p>
          {disclosureNote ? (
            <p className={cn('text-xs', secondaryMutedClasses)}>{disclosureNote}</p>
          ) : null}
        </div>
      </div>
    </footer>
  );
}

export default SiteFooter;
