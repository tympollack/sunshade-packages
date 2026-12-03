import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import {
  useUserAvatar,
  invalidateUserAvatarCache,
  sanitizeAvatarUrl,
  configureAvatarClient,
  type AvatarSupabaseClientLike,
  type AvatarRenderRow,
} from '../hooks/useUserAvatar';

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

  it('does not enter a render loop with inline initialUrls when userId is missing or cacheTtlMs is 0', async () => {
    let renderCount = 0;

    function InlinePreloadProbe({ id, ttl }: { id: string | null; ttl: number }) {
      renderCount += 1;
      const { chipUrl, isLoading } = useUserAvatar(id, {
        cacheTtlMs: ttl,
        initialUrls: {
          chip: 'https://assets.sunshade.icu/renders/preview/1/chip.webp',
          profile: null,
          landscape: null,
        },
      });
      return (
        <div>
          <span data-testid="chip">{chipUrl ?? 'none'}</span>
          <span data-testid="loading">{String(isLoading)}</span>
        </div>
      );
    }

    const { rerender } = render(<InlinePreloadProbe id={null} ttl={300000} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('chip').textContent).toBe(
      'https://assets.sunshade.icu/renders/preview/1/chip.webp'
    );
    expect(renderCount).toBeLessThan(5);

    renderCount = 0;
    rerender(<InlinePreloadProbe id="user-zero-ttl" ttl={0} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('chip').textContent).toBe(
      'https://assets.sunshade.icu/renders/preview/1/chip.webp'
    );
    expect(renderCount).toBeLessThan(5);
  });

  it('scopes cache and in-flight requests per data source so custom clients/fetchers do not mix', async () => {
    const publicClient = createMockSupabase(async () => ({
      data: null,
      error: null,
    }));
    const draftFetcher = vi.fn(async () => ({
      chip: 'https://assets.sunshade.icu/renders/draft/chip.webp',
      profile: null,
      landscape: null,
      updatedAt: null,
    }));

    function SourceProbe({ useDraft }: { useDraft: boolean }) {
      const result = useUserAvatar(
        'user-source-mix',
        useDraft ? { fetcher: draftFetcher } : { supabaseClient: publicClient.client }
      );
      return (
        <div>
          <span data-testid="loading">{String(result.isLoading)}</span>
          <span data-testid="chip">{result.chipUrl ?? 'none'}</span>
        </div>
      );
    }

    const { rerender } = render(<SourceProbe useDraft={false} />);
    await waitFor(() => {
      expect(screen.getByTestId('loading').textContent).toBe('false');
    });
    expect(screen.getByTestId('chip').textContent).toBe('none');
    expect(publicClient.maybeSingle).toHaveBeenCalledTimes(1);

    rerender(<SourceProbe useDraft={true} />);
    await waitFor(() => {
      expect(screen.getByTestId('chip').textContent).toBe(
        'https://assets.sunshade.icu/renders/draft/chip.webp'
      );
    });
    expect(draftFetcher).toHaveBeenCalledTimes(1);
  });

  it('never leaks previous user avatar when userId changes with fetching disabled or on fetch error', async () => {
    const failingMock = createMockSupabase(async (uid) => {
      if (uid === 'alice') {
        return {
          data: {
            user_id: 'alice',
            render_chip_url: 'https://assets.sunshade.icu/renders/alice/1/chip.webp',
          },
          error: null,
        };
      }
      return { data: null, error: { message: 'Bob lookup failed' } };
    });

    function NavProbe({
      uid,
      enabled,
      preloadedChip,
    }: {
      uid: string;
      enabled: boolean;
      preloadedChip?: string;
    }) {
      const { chipUrl, error } = useUserAvatar(uid, {
        supabaseClient: failingMock.client,
        enabled,
        initialUrls: preloadedChip ? { chip: preloadedChip } : undefined,
      });
      return (
        <div>
          <span data-testid="chip">{chipUrl ?? 'none'}</span>
          <span data-testid="err">{error ?? 'ok'}</span>
        </div>
      );
    }

    // 1. Disabled fetching navigation: Alice -> Bob updates to Bob's preload
    const { rerender } = render(
      <NavProbe uid="alice" enabled={false} preloadedChip="https://assets.sunshade.icu/renders/alice/1/chip.webp" />
    );
    expect(screen.getByTestId('chip').textContent).toContain('/alice/1/chip.webp');

    rerender(
      <NavProbe uid="bob" enabled={false} preloadedChip="https://assets.sunshade.icu/renders/bob/1/chip.webp" />
    );
    expect(screen.getByTestId('chip').textContent).toContain('/bob/1/chip.webp');

    // 2. Enabled fetching navigation: Alice loads, then Bob fails -> must not show Alice
    rerender(<NavProbe uid="alice" enabled={true} />);
    await waitFor(() => {
      expect(screen.getByTestId('chip').textContent).toContain('/alice/1/chip.webp');
    });

    rerender(<NavProbe uid="bob" enabled={true} />);
    await waitFor(() => {
      expect(screen.getByTestId('err').textContent).toBe('Bob lookup failed');
    });
    expect(screen.getByTestId('chip').textContent).toBe('none');
  });

  it('hydrates missing landscape when an earlier consumer only preloaded a partial chip URL', async () => {
    const mock = createMockSupabase(async () => ({
      data: {
        user_id: 'user-partial',
        render_chip_url: 'https://assets.sunshade.icu/renders/user-partial/1/chip.webp',
        render_profile_url: 'https://assets.sunshade.icu/renders/user-partial/1/profile.webp',
        render_landscape_url: 'https://assets.sunshade.icu/renders/user-partial/1/landscape.webp',
      },
      error: null,
    }));

    function PartialPreloadHarness({ showLandscape }: { showLandscape: boolean }) {
      const header = useUserAvatar('user-partial', {
        supabaseClient: mock.client,
        initialUrls: {
          chip: 'https://assets.sunshade.icu/renders/user-partial/1/chip.webp',
        },
      });
      return (
        <div>
          <span data-testid="header-chip">{header.chipUrl ?? 'none'}</span>
          {showLandscape && <LandscapeProbe />}
        </div>
      );
    }

    function LandscapeProbe() {
      const habitat = useUserAvatar('user-partial', { supabaseClient: mock.client });
      return <span data-testid="habitat-landscape">{habitat.landscapeUrl ?? 'none'}</span>;
    }

    const { rerender } = render(<PartialPreloadHarness showLandscape={false} />);
    // Preloaded chip displays immediately
    expect(screen.getByTestId('header-chip').textContent).toContain('/chip.webp');

    rerender(<PartialPreloadHarness showLandscape={true} />);
    await waitFor(() => {
      expect(screen.getByTestId('habitat-landscape').textContent).toContain('/landscape.webp');
    });
    expect(mock.maybeSingle).toHaveBeenCalledTimes(1);
  });
});
