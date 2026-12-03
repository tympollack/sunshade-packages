import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import {
  useUserAvatar,
  invalidateUserAvatarCache,
  primeUserAvatarCache,
  sanitizeAvatarUrl,
  configureAvatarClient,
  type AvatarSupabaseClientLike,
  type AvatarRenderRow,
} from '../hooks/useUserAvatar';
import { AvatarChip } from '../components/Avatar/AvatarChip';
import { AvatarLandscape, LandscapeBackdrop } from '../components/Avatar/AvatarLandscape';

function createMockSupabase(
  handler: (userId: string) => Promise<{ data: AvatarRenderRow | null; error: { message: string } | null }>
) {
  const maybeSingle = vi.fn();
  const eq = vi.fn((_col: string, val: string) => ({
    maybeSingle: () => {
      maybeSingle(val);
      return handler(val);
    },
  }));
  const select = vi.fn(() => ({ eq }));
  const from = vi.fn(() => ({ select }));
  const schema = vi.fn(() => ({ from }));

  const client: AvatarSupabaseClientLike = { schema };
  return { client, schema, from, select, eq, maybeSingle };
}

describe('sanitizeAvatarUrl', () => {
  it('accepts https, http, and raster data URLs while rejecting empty or unsafe schemes', () => {
    expect(sanitizeAvatarUrl('https://assets.sunshade.icu/renders/u1/1/chip.webp')).toBe(
      'https://assets.sunshade.icu/renders/u1/1/chip.webp'
    );
    expect(sanitizeAvatarUrl('data:image/webp;base64,UklGRh4=')).toBe(
      'data:image/webp;base64,UklGRh4='
    );
    expect(sanitizeAvatarUrl('')).toBeNull();
    expect(sanitizeAvatarUrl('   ')).toBeNull();
    expect(sanitizeAvatarUrl('javascript:alert(1)')).toBeNull();
    expect(sanitizeAvatarUrl('data:image/svg+xml,<svg/>')).toBeNull();
    expect(sanitizeAvatarUrl(null)).toBeNull();
  });
});

describe('useUserAvatar Hook', () => {
  beforeEach(() => {
    invalidateUserAvatarCache();
    configureAvatarClient(null);
  });

  afterEach(() => {
    invalidateUserAvatarCache();
    configureAvatarClient(null);
    vi.restoreAllMocks();
  });

  it('queries hub.user_avatar_renders and caches result across subsequent renders', async () => {
    const mock = createMockSupabase(async () => ({
      data: {
        user_id: 'user-1',
        render_chip_url: 'https://assets.sunshade.icu/renders/user-1/42/chip.webp',
        render_profile_url: 'https://assets.sunshade.icu/renders/user-1/42/profile.webp',
        render_landscape_url: 'https://assets.sunshade.icu/renders/user-1/42/landscape.webp',
        updated_at: '2026-12-03T00:00:00Z',
      },
      error: null,
    }));

    function Probe() {
      const { chipUrl, profileUrl, landscapeUrl, isLoading } = useUserAvatar('user-1', {
        supabaseClient: mock.client,
      });
      return (
        <div>
          <span data-testid="loading">{String(isLoading)}</span>
          <span data-testid="chip">{chipUrl ?? 'none'}</span>
          <span data-testid="profile">{profileUrl ?? 'none'}</span>
          <span data-testid="landscape">{landscapeUrl ?? 'none'}</span>
        </div>
      );
    }

    const { unmount } = render(<Probe />);

    await waitFor(() => {
      expect(screen.getByTestId('loading').textContent).toBe('false');
    });

    expect(mock.schema).toHaveBeenCalledWith('hub');
    expect(mock.from).toHaveBeenCalledWith('user_avatar_renders');
    expect(mock.maybeSingle).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('chip').textContent).toBe(
      'https://assets.sunshade.icu/renders/user-1/42/chip.webp'
    );
    expect(screen.getByTestId('profile').textContent).toBe(
      'https://assets.sunshade.icu/renders/user-1/42/profile.webp'
    );
    expect(screen.getByTestId('landscape').textContent).toBe(
      'https://assets.sunshade.icu/renders/user-1/42/landscape.webp'
    );

    unmount();

    // Second mount hits in-memory cache with zero network requests
    render(<Probe />);
    expect(screen.getByTestId('loading').textContent).toBe('false');
    expect(screen.getByTestId('chip').textContent).toBe(
      'https://assets.sunshade.icu/renders/user-1/42/chip.webp'
    );
    expect(mock.maybeSingle).toHaveBeenCalledTimes(1);
  });

  it('deduplicates concurrent in-flight requests for the same userId across multiple cards', async () => {
    let resolveQuery!: (val: { data: AvatarRenderRow | null; error: null }) => void;
    const mock = createMockSupabase(
      () =>
        new Promise((resolve) => {
          resolveQuery = resolve;
        })
    );

    function MultiConsumer() {
      const a = useUserAvatar('user-shared', { supabaseClient: mock.client });
      const b = useUserAvatar('user-shared', { supabaseClient: mock.client });
      const c = useUserAvatar('user-shared', { supabaseClient: mock.client });
      return (
        <div>
          <span data-testid="a">{a.chipUrl ?? 'pending'}</span>
          <span data-testid="b">{b.chipUrl ?? 'pending'}</span>
          <span data-testid="c">{c.chipUrl ?? 'pending'}</span>
        </div>
      );
    }

    render(<MultiConsumer />);

    await waitFor(() => {
      expect(mock.maybeSingle).toHaveBeenCalledTimes(1);
    });

    await act(async () => {
      resolveQuery({
        data: {
          user_id: 'user-shared',
          render_chip_url: 'https://assets.sunshade.icu/renders/user-shared/1/chip.webp',
        },
        error: null,
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('a').textContent).toContain('chip.webp');
      expect(screen.getByTestId('b').textContent).toContain('chip.webp');
      expect(screen.getByTestId('c').textContent).toContain('chip.webp');
    });

    expect(mock.maybeSingle).toHaveBeenCalledTimes(1);
  });

  it('handles Supabase errors gracefully without crashing and supports refetch', async () => {
    let shouldFail = true;
    const mock = createMockSupabase(async () => {
      if (shouldFail) {
        return { data: null, error: { message: 'Temporary RLS outage' } };
      }
      return {
        data: {
          user_id: 'user-err',
          render_chip_url: 'https://assets.sunshade.icu/renders/user-err/2/chip.webp',
        },
        error: null,
      };
    });

    function ErrorProbe() {
      const { chipUrl, error, isLoading, refetch } = useUserAvatar('user-err', {
        supabaseClient: mock.client,
      });
      return (
        <div>
          <span data-testid="loading">{String(isLoading)}</span>
          <span data-testid="err">{error ?? 'ok'}</span>
          <span data-testid="chip">{chipUrl ?? 'none'}</span>
          <button type="button" onClick={() => void refetch()}>
            Retry
          </button>
        </div>
      );
    }

    render(<ErrorProbe />);

    await waitFor(() => {
      expect(screen.getByTestId('err').textContent).toBe('Temporary RLS outage');
    });
    expect(screen.getByTestId('chip').textContent).toBe('none');

    shouldFail = false;
    fireEvent.click(screen.getByText('Retry'));

    await waitFor(() => {
      expect(screen.getByTestId('chip').textContent).toBe(
        'https://assets.sunshade.icu/renders/user-err/2/chip.webp'
      );
      expect(screen.getByTestId('err').textContent).toBe('ok');
    });
  });

  it('revalidates on window focus when revalidateOnFocus is enabled', async () => {
    let version = 1;
    const mock = createMockSupabase(async () => ({
      data: {
        user_id: 'user-focus',
        render_chip_url: `https://assets.sunshade.icu/renders/user-focus/${version}/chip.webp`,
      },
      error: null,
    }));

    function FocusProbe() {
      const { chipUrl } = useUserAvatar('user-focus', {
        supabaseClient: mock.client,
        revalidateOnFocus: true,
      });
      return <span data-testid="chip">{chipUrl ?? 'none'}</span>;
    }

    render(<FocusProbe />);

    await waitFor(() => {
      expect(screen.getByTestId('chip').textContent).toContain('/1/chip.webp');
    });

    version = 2;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('chip').textContent).toContain('/2/chip.webp');
    });
  });
});

describe('AvatarChip Component', () => {
  beforeEach(() => {
    invalidateUserAvatarCache();
    configureAvatarClient(null);
  });

  it('shows skeleton shimmer while loading, fades in single WebP img, and renders zero canvas nodes', async () => {
    primeUserAvatarCache('user-chip', {
      chip: 'https://assets.sunshade.icu/renders/user-chip/10/chip.webp',
    });

    const { container } = render(
      <AvatarChip userId="user-chip" displayName="Tymz" size="md" testID="chip-test" />
    );

    // Zero canvas elements in consumer apps
    expect(container.querySelectorAll('canvas').length).toBe(0);

    // Skeleton visible before img onLoad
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

    // Primary fails -> falls back to legacy fallbackUrl
    fireEvent.error(primaryImg);
    const fallbackImg = screen.getByTestId('chip-fb-img') as HTMLImageElement;
    expect(fallbackImg.src).toBe('https://cdn.sunshade.icu/legacy-avatar.png');

    // Fallback also fails -> falls back to initials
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
});
