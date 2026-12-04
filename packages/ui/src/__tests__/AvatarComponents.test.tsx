import React from 'react';
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import {
  invalidateUserAvatarCache,
  primeUserAvatarCache,
  configureAvatarClient,
} from '../hooks/useUserAvatar';
import { AvatarChip } from '../components/Avatar/AvatarChip';
import { AvatarLandscape, LandscapeBackdrop } from '../components/Avatar/AvatarLandscape';

describe('AvatarChip Component', () => {
  beforeEach(() => {
    invalidateUserAvatarCache();
    configureAvatarClient(null);
  });

  it('shows skeleton shimmer while loading, fades in single WebP img, and renders zero canvas nodes', () => {
    primeUserAvatarCache('user-chip', {
      chip: 'https://assets.sunshade.icu/renders/user-chip/10/chip.webp',
    });

    const { container } = render(
      <AvatarChip userId="user-chip" displayName="Tymz" size="md" testID="chip-test" />
    );

    expect(container.querySelectorAll('canvas').length).toBe(0);
    expect(screen.getByTestId('chip-test-skeleton')).toBeDefined();

    const img = screen.getByTestId('chip-test-img') as HTMLImageElement;
    expect(img.src).toBe('https://assets.sunshade.icu/renders/user-chip/10/chip.webp');
    expect(img.className).toContain('opacity-0');

    fireEvent.load(img);

    expect(img.className).toContain('opacity-100');
    expect(screen.queryByTestId('chip-test-skeleton')).toBeNull();
  });

  it('falls back to fallbackUrl on image error and to displayName initials when both fail', () => {
    primeUserAvatarCache('user-fb', {
      chip: 'https://assets.sunshade.icu/renders/user-fb/1/chip.webp',
    });

    render(
      <AvatarChip
        userId="user-fb"
        displayName="Ada Lovelace"
        fallbackUrl="https://cdn.sunshade.icu/legacy-avatar.png"
        testID="chip-fb"
      />
    );

    const primaryImg = screen.getByTestId('chip-fb-img') as HTMLImageElement;
    expect(primaryImg.src).toBe('https://assets.sunshade.icu/renders/user-fb/1/chip.webp');

    fireEvent.error(primaryImg);
    const fallbackImg = screen.getByTestId('chip-fb-img') as HTMLImageElement;
    expect(fallbackImg.src).toBe('https://cdn.sunshade.icu/legacy-avatar.png');

    fireEvent.error(fallbackImg);
    const initials = screen.getByTestId('chip-fb-fallback');
    expect(initials.textContent).toBe('AL');
  });

  it('prefers 512x512 profile URL when resolution="profile" is requested', () => {
    primeUserAvatarCache('user-prof', {
      chip: 'https://assets.sunshade.icu/renders/user-prof/5/chip.webp',
      profile: 'https://assets.sunshade.icu/renders/user-prof/5/profile.webp',
    });

    render(
      <AvatarChip
        userId="user-prof"
        resolution="profile"
        size="xl"
        shape="rounded"
        testID="chip-prof"
      />
    );

    const img = screen.getByTestId('chip-prof-img') as HTMLImageElement;
    expect(img.src).toBe('https://assets.sunshade.icu/renders/user-prof/5/profile.webp');
    expect(screen.getByTestId('chip-prof').className).toContain('rounded-2xl');
  });

  it('falls back to initials when src and fallbackUrl share the same broken URL', () => {
    const brokenUrl = 'https://assets.sunshade.icu/renders/deleted/chip.webp';
    render(
      <AvatarChip
        src={brokenUrl}
        fallbackUrl={brokenUrl}
        displayName="Grace Hopper"
        testID="chip-same-url"
      />
    );

    const img = screen.getByTestId('chip-same-url-img') as HTMLImageElement;
    fireEvent.error(img);

    expect(screen.queryByTestId('chip-same-url-img')).toBeNull();
    expect(screen.getByTestId('chip-same-url-fallback').textContent).toBe('GH');
  });
});

describe('AvatarLandscape Component', () => {
  beforeEach(() => {
    invalidateUserAvatarCache();
    configureAvatarClient(null);
  });

  it('renders flattened 1080p landscape WebP with fade-in, contrast scrim, and zero canvas nodes', () => {
    primeUserAvatarCache('user-land', {
      landscape: 'https://assets.sunshade.icu/renders/user-land/9/landscape.webp',
    });

    const { container } = render(
      <AvatarLandscape userId="user-land" testID="land-test">
        <span>Hero Stats</span>
      </AvatarLandscape>
    );

    expect(container.querySelectorAll('canvas').length).toBe(0);
    expect(screen.getByText('Hero Stats')).toBeDefined();

    const img = screen.getByTestId('land-test-img') as HTMLImageElement;
    expect(img.src).toBe('https://assets.sunshade.icu/renders/user-land/9/landscape.webp');
    expect(img.className).toContain('opacity-0');
    expect(screen.queryByTestId('land-test-scrim')).toBeNull();

    fireEvent.load(img);

    expect(img.className).toContain('opacity-100');
    expect(screen.getByTestId('land-test-scrim')).toBeDefined();
    expect(screen.queryByTestId('land-test-skeleton')).toBeNull();
  });

  it('exports LandscapeBackdrop alias and degrades cleanly when no landscape URL exists', () => {
    expect(LandscapeBackdrop).toBe(AvatarLandscape);

    primeUserAvatarCache('user-empty', {
      chip: null,
      profile: null,
      landscape: null,
    });

    render(<LandscapeBackdrop userId="user-empty" layout="banner" testID="land-empty" />);

    expect(screen.queryByTestId('land-empty-img')).toBeNull();
    expect(screen.getByTestId('land-empty-ambient')).toBeDefined();
    expect(screen.getByTestId('land-empty').className).toContain('aspect-video');
  });

  it('falls back to ambient backdrop when src and fallbackUrl share the same broken URL', () => {
    const brokenUrl = 'https://assets.sunshade.icu/renders/deleted/landscape.webp';
    render(
      <AvatarLandscape
        src={brokenUrl}
        fallbackUrl={brokenUrl}
        testID="land-same-url"
      />
    );

    const img = screen.getByTestId('land-same-url-img') as HTMLImageElement;
    fireEvent.error(img);

    expect(screen.queryByTestId('land-same-url-img')).toBeNull();
    expect(screen.queryByTestId('land-same-url-skeleton')).toBeNull();
    expect(screen.getByTestId('land-same-url-ambient')).toBeDefined();
  });
});
