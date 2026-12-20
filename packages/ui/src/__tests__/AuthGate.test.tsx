import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { AuthGate, type AuthGateSupabaseClient } from '../components/AuthGate';

function createMockSupabaseClient(overrides?: {
  onGetSession?: () => Promise<{ data: { session: null } }>;
}) {
  const unsubscribe = vi.fn();
  const getSession = vi.fn(
    overrides?.onGetSession ?? (async () => ({ data: { session: null } }))
  );
  const onAuthStateChange = vi.fn(() => ({
    data: { subscription: { unsubscribe } },
  }));

  const client = {
    auth: {
      getSession,
      onAuthStateChange,
      signInWithPassword: vi.fn(),
    },
    from: vi.fn(),
  } as unknown as AuthGateSupabaseClient;

  return { client, getSession, onAuthStateChange, unsubscribe };
}

describe('AuthGate caller-supplied Supabase client & sync-init guard', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses the caller-provided supabaseClient instead of reading Next.js env vars', async () => {
    const { client, getSession, onAuthStateChange, unsubscribe } = createMockSupabaseClient();

    const { unmount } = render(
      <AuthGate supabaseClient={client}>
        <div>Protected Content</div>
      </AuthGate>
    );

    await waitFor(() => {
      expect(getSession).toHaveBeenCalledTimes(1);
    });
    expect(onAuthStateChange).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(screen.queryByText(/Initializing Secure Session/i)).toBeNull();
    });

    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it('catches synchronous auth client initialization errors instead of crashing', async () => {
    const throwingClient = {
      get auth() {
        throw new Error('Missing NEXT_PUBLIC_SUPABASE_URL');
      },
    } as unknown as AuthGateSupabaseClient;

    render(
      <AuthGate supabaseClient={throwingClient}>
        <div>Protected Content</div>
      </AuthGate>
    );

    await waitFor(() => {
      expect(screen.getByText('Auth Error')).toBeTruthy();
      expect(screen.getByText('Missing NEXT_PUBLIC_SUPABASE_URL')).toBeTruthy();
    });
  });
});
