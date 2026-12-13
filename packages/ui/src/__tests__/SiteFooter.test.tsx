import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import {
  SiteFooter,
  DEFAULT_ECOSYSTEM_LINKS,
  DEFAULT_LEGAL_LINKS,
  type FooterLink,
} from '../index';
import { VIEWPORT_PRESETS, getViewportContainerStyle } from './utils/withViewport';

describe('SiteFooter', () => {
  it('renders semantic contentinfo landmark with default brand mark, tagline, and location', () => {
    render(<SiteFooter />);

    const footer = screen.getByRole('contentinfo');
    expect(footer).toBeDefined();
    expect(footer.tagName.toLowerCase()).toBe('footer');

    expect(screen.getByText('SunShade')).toBeDefined();
    const systemsAccent = screen.getByText('Systems');
    expect(systemsAccent.style.color).toBe('var(--canopy-footer-accent)');

    expect(
      screen.getByText(
        'Community-owned edge infrastructure, zero-extraction civic tools, and the 20-hour builder guild.'
      )
    ).toBeDefined();
    expect(screen.getByText('Cincinnati, OH')).toBeDefined();
  });

  it('renders default Ecosystem and Legal links with valid https:// URLs and zero # placeholders', () => {
    render(<SiteFooter />);

    const expectedEcosystem: Array<[string, string]> = [
      ['The Digital Canopy', 'https://www.sunshade.icu'],
      ['SunShade Hub', 'https://hub.sunshade.icu'],
      ['Public Tracker & Bounties', 'https://track.sunshade.icu'],
      ['Field Infrastructure', 'https://madeintheshade.wtf'],
      ['Documentation', 'https://docs.sunshade.icu'],
    ];

    const expectedLegal: Array<[string, string]> = [
      ['Privacy Policy', 'https://sunshade.icu/privacy'],
      ['EULA & Terms', 'https://sunshade.icu/eula'],
    ];

    const ecosystemNav = screen.getByRole('navigation', { name: 'Ecosystem' });
    for (const [label, href] of expectedEcosystem) {
      const link = within(ecosystemNav).getByRole('link', { name: label });
      expect(link.getAttribute('href')).toBe(href);
    }

    const legalNav = screen.getByRole('navigation', { name: 'Legal and Trust' });
    for (const [label, href] of expectedLegal) {
      const link = within(legalNav).getByRole('link', { name: label });
      expect(link.getAttribute('href')).toBe(href);
    }

    const allLinks = screen.getAllByRole('link');
    expect(allLinks.length).toBe(DEFAULT_ECOSYSTEM_LINKS.length + DEFAULT_LEGAL_LINKS.length);
    for (const link of allLinks) {
      const href = link.getAttribute('href') || '';
      expect(href.startsWith('https://')).toBe(true);
      expect(href).not.toBe('#');
      expect(href.includes('#')).toBe(false);
    }
  });

  it('renders copyright with current year by default and respects copyrightYear override', () => {
    const currentYear = new Date().getFullYear();
    const { rerender } = render(<SiteFooter />);

    expect(
      screen.getByText(`© ${currentYear} SunShade Systems, LLC. All rights reserved.`)
    ).toBeDefined();

    rerender(<SiteFooter copyrightYear={2026} />);
    expect(screen.getByText('© 2026 SunShade Systems, LLC. All rights reserved.')).toBeDefined();

    rerender(<SiteFooter copyrightYear={2030} />);
    expect(screen.getByText('© 2030 SunShade Systems, LLC. All rights reserved.')).toBeDefined();
  });

  it('renders disclosureNote when provided and omits it cleanly when undefined', () => {
    const { rerender } = render(<SiteFooter />);
    expect(screen.queryByText(/Public aggregate data only/i)).toBeNull();

    rerender(<SiteFooter disclosureNote="Public aggregate data only." />);
    expect(screen.getByText('Public aggregate data only.')).toBeDefined();
  });

  it('omits target="_blank" and rel="noopener noreferrer" for links matching currentOrigin', () => {
    render(<SiteFooter currentOrigin="https://www.sunshade.icu/" />);

    const canopyLink = screen.getByRole('link', { name: 'The Digital Canopy' });
    expect(canopyLink.getAttribute('target')).toBeNull();
    expect(canopyLink.getAttribute('rel')).toBeNull();
    expect(canopyLink.getAttribute('data-active-origin')).toBe('true');

    const hubLink = screen.getByRole('link', { name: 'SunShade Hub' });
    expect(hubLink.getAttribute('target')).toBe('_blank');
    expect(hubLink.getAttribute('rel')).toBe('noopener noreferrer');
    expect(hubLink.getAttribute('data-active-origin')).toBeNull();

    const privacyLink = screen.getByRole('link', { name: 'Privacy Policy' });
    expect(privacyLink.getAttribute('target')).toBe('_blank');
    expect(privacyLink.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('respects explicit external overrides on FooterLink entries', () => {
    const customEcosystem: FooterLink[] = [
      { label: 'Internal Route', href: '/status' },
      { label: 'Forced External Same-Site', href: 'https://www.sunshade.icu/map', external: true },
      { label: 'Forced Same-Tab Partner', href: 'https://hub.sunshade.icu', external: false },
    ];

    render(
      <SiteFooter
        currentOrigin="https://www.sunshade.icu"
        ecosystemLinks={customEcosystem}
      />
    );

    const internalLink = screen.getByRole('link', { name: 'Internal Route' });
    expect(internalLink.getAttribute('target')).toBeNull();
    expect(internalLink.getAttribute('rel')).toBeNull();

    const forcedExternal = screen.getByRole('link', { name: 'Forced External Same-Site' });
    expect(forcedExternal.getAttribute('target')).toBe('_blank');
    expect(forcedExternal.getAttribute('rel')).toBe('noopener noreferrer');

    const forcedSameTab = screen.getByRole('link', { name: 'Forced Same-Tab Partner' });
    expect(forcedSameTab.getAttribute('target')).toBeNull();
    expect(forcedSameTab.getAttribute('rel')).toBeNull();
  });

  it('renders optional socialLinks and filters out placeholder # or empty links', () => {
    render(
      <SiteFooter
        socialLinks={[
          { label: 'GitHub', href: 'https://github.com/digitalcanopy' },
          { label: 'Placeholder', href: '#' },
          { label: 'Empty', href: '   ' },
          { label: 'Bluesky', href: 'https://bsky.app/profile/sunshade.icu' },
        ]}
      />
    );

    const socialNav = screen.getByRole('navigation', { name: 'Social links' });
    expect(within(socialNav).getByRole('link', { name: 'GitHub' })).toBeDefined();
    expect(within(socialNav).getByRole('link', { name: 'Bluesky' })).toBeDefined();
    expect(within(socialNav).queryByText('Placeholder')).toBeNull();
    expect(within(socialNav).queryByText('Empty')).toBeNull();
  });

  it('applies dark and light variant surfaces, custom brandMark, tap targets, and focus rings', () => {
    const { rerender } = render(
      <SiteFooter
        brandMark={<span data-testid="custom-brand">Custom Brand</span>}
        tagline="Custom tagline"
        location="Covington, KY"
        className="custom-footer-class"
      />
    );

    const footer = screen.getByRole('contentinfo');
    expect(footer.style.backgroundColor).toBe('var(--canopy-footer-surface)');
    expect(footer.style.borderTopColor).toBe('var(--canopy-footer-divider)');
    expect(footer.className).toContain('custom-footer-class');
    expect(screen.getByTestId('custom-brand')).toBeDefined();
    expect(screen.getByText('Custom tagline')).toBeDefined();
    expect(screen.getByText('Covington, KY')).toBeDefined();

    const firstLink = screen.getByRole('link', { name: 'The Digital Canopy' });
    expect(firstLink.className).toContain('min-h-[32px]');
    expect(firstLink.className).toContain('canopy-site-footer-link');
    expect(firstLink.className).toContain('focus-visible:outline-none');
    const footerStyles = footer.querySelector('style')?.textContent || '';
    expect(footerStyles).toContain('outline: 2px solid #CC5500');
    expect(footerStyles).toContain('outline-color: var(--canopy-footer-accent)');

    rerender(<SiteFooter variant="light" />);
    const lightFooter = screen.getByRole('contentinfo');
    expect(lightFooter.style.backgroundColor).toBe('var(--canopy-footer-surface)');
    expect(lightFooter.style.color).toBe('var(--canopy-footer-text)');
    expect(lightFooter.style.borderTopColor).toBe('var(--canopy-footer-divider)');
    expect(lightFooter.style.getPropertyValue('--canopy-footer-surface')).toBe('#F9F9F9');
  });

  it('supports partial theme overrides, custom copyright holders, and inline style escape hatches', () => {
    render(
      <SiteFooter
        theme={{
          accentColor: 'var(--links-accent)',
          surfaceColor: '#020617',
          linkColor: '#cbd5e1',
          linkHoverColor: '#f8fafc',
          dividerColor: 'rgba(148, 163, 184, 0.24)',
        }}
        copyrightHolder="Example Cooperative"
        copyrightYear={2026}
        style={{ borderTopWidth: '2px' }}
      />
    );

    const footer = screen.getByRole('contentinfo');
    expect(footer.style.getPropertyValue('--canopy-footer-accent')).toBe('var(--links-accent)');
    expect(footer.style.getPropertyValue('--canopy-footer-surface')).toBe('#020617');
    expect(footer.style.getPropertyValue('--canopy-footer-link')).toBe('#cbd5e1');
    expect(footer.style.getPropertyValue('--canopy-footer-link-hover')).toBe('#f8fafc');
    expect(footer.style.getPropertyValue('--canopy-footer-divider')).toBe('rgba(148, 163, 184, 0.24)');
    expect(footer.style.borderTopWidth).toBe('2px');
    expect(screen.getByText('© 2026 Example Cooperative. All rights reserved.')).toBeDefined();
  });

  it('retains baseline theme defaults when override fields are explicitly undefined', () => {
    render(
      <SiteFooter
        theme={{
          textColor: undefined,
          linkColor: '#cbd5e1',
        }}
      />
    );

    const footer = screen.getByRole('contentinfo');
    expect(footer.style.getPropertyValue('--canopy-footer-text')).toBe('#F9F9F9');
    expect(footer.style.getPropertyValue('--canopy-footer-link')).toBe('#cbd5e1');
  });

  it('renders cleanly within a 320px compact viewport without fixed overflow widths', () => {
    const compact = VIEWPORT_PRESETS.compact;
    const { container } = render(
      <div style={getViewportContainerStyle(compact)}>
        <SiteFooter
          disclosureNote="Public aggregate data only."
          socialLinks={[{ label: 'GitHub', href: 'https://github.com/digitalcanopy' }]}
        />
      </div>
    );

    const footer = screen.getByRole('contentinfo');
    expect(footer.className).toContain('overflow-x-hidden');
    expect(container.innerHTML).toContain('grid-cols-1 md:grid-cols-3');

    const style = window.getComputedStyle(footer);
    const fixedWidth = parseFloat(style.width);
    if (!isNaN(fixedWidth) && fixedWidth > 0) {
      expect(fixedWidth).toBeLessThanOrEqual(compact.width);
    }
  });
});
