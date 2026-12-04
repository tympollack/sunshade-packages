import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import {
  useUserAvatar,
  invalidateUserAvatarCache,
  configureAvatarClient,
  type AvatarSupabaseClientLike,
  type AvatarRenderRow,
} from '../hooks/useUserAvatar';
import { AvatarChip } from '../components/Avatar/AvatarChip';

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
  return { client, maybeSingle };
}

describe('Avatar Cache & Preload Regression Suite (PR #42)', () => {
  beforeEach(() => {
    invalidateUserAvatarCache();
    configureAvatarClient(null);
  });

  afterEach(() => {
    invalidateUserAvatarCache();
    configureAvatarClient(null);
    vi.restoreAllMocks();
  });

  it('does not stay stuck loading when given a complete preload with all-null URLs', () => {
    const fetcher = vi.fn(async () => ({
      chip: 'https://assets.sunshade.icu/should-not-fetch.webp',
      profile: null,
      landscape: null,
      updatedAt: null,
    }));

    function EmptyPreloadProbe() {
      const { isLoading, chipUrl } = useUserAvatar('user-empty-preload', {
        fetcher,
        initialUrls: { chip: null, profile: null, landscape: null },
      });
      return (
        <div>
          <span data-testid="loading">{String(isLoading)}</span>
          <span data-testid="chip">{chipUrl ?? 'none'}</span>
          <AvatarChip
            userId="user-empty-preload"
            displayName="No Avatar"
            hookOptions={{
              fetcher,
              initialUrls: { chip: null, profile: null, landscape: null },
            }}
            testID="empty-preload-chip"
          />
        </div>
      );
    }

    render(<EmptyPreloadProbe />);

    expect(screen.getByTestId('loading').textContent).toBe('false');
    expect(screen.getByTestId('chip').textContent).toBe('none');
    expect(screen.queryByTestId('empty-preload-chip-skeleton')).toBeNull();
    expect(screen.getByTestId('empty-preload-chip-fallback').textContent).toBe('NA');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('forces a fresh lookup after configureAvatarClient replaces the default client', async () => {
    const clientA = createMockSupabase(async () => ({
      data: {
        user_id: 'user-switch',
        render_chip_url: 'https://assets.sunshade.icu/renders/client-a/chip.webp',
      },
      error: null,
    }));
    const clientB = createMockSupabase(async () => ({
      data: {
        user_id: 'user-switch',
        render_chip_url: 'https://assets.sunshade.icu/renders/client-b/chip.webp',
      },
      error: null,
    }));

    function DefaultClientProbe() {
      const { chipUrl, isLoading } = useUserAvatar('user-switch');
      return (
        <div>
          <span data-testid="loading">{String(isLoading)}</span>
          <span data-testid="chip">{chipUrl ?? 'none'}</span>
        </div>
      );
    }

    configureAvatarClient(clientA.client);
    const { unmount } = render(<DefaultClientProbe />);

    await waitFor(() => {
      expect(screen.getByTestId('chip').textContent).toContain('/client-a/chip.webp');
    });
    expect(clientA.maybeSingle).toHaveBeenCalledTimes(1);

    unmount();

    // Switch default client -> must NOT reuse clientA's cached avatar
    configureAvatarClient(clientB.client);
    render(<DefaultClientProbe />);

    await waitFor(() => {
      expect(screen.getByTestId('chip').textContent).toContain('/client-b/chip.webp');
    });
    expect(clientB.maybeSingle).toHaveBeenCalledTimes(1);
  });

  it('evicts custom-source entries on full flush even after a prior per-user invalidation', async () => {
    let version = 1;
    const customFetcher = vi.fn(async () => ({
      chip: `https://assets.sunshade.icu/renders/custom/${version}/chip.webp`,
      profile: null,
      landscape: null,
      updatedAt: null,
    }));

    function CustomSourceProbe() {
      const { chipUrl } = useUserAvatar('user-epoch', { fetcher: customFetcher });
      return <span data-testid="chip">{chipUrl ?? 'none'}</span>;
    }

    // 1. Per-user invalidation advances per-user epoch first
    invalidateUserAvatarCache('user-epoch');

    // 2. Populate custom-fetcher cache
    const { unmount } = render(<CustomSourceProbe />);
    await waitFor(() => {
      expect(screen.getByTestId('chip').textContent).toContain('/1/chip.webp');
    });
    expect(customFetcher).toHaveBeenCalledTimes(1);
    unmount();

    // 3. Full flush must advance strictly past the per-user epoch and evict the custom-source entry
    version = 2;
    invalidateUserAvatarCache();

    render(<CustomSourceProbe />);
    await waitFor(() => {
      expect(screen.getByTestId('chip').textContent).toContain('/2/chip.webp');
    });
    expect(customFetcher).toHaveBeenCalledTimes(2);
  });
});
