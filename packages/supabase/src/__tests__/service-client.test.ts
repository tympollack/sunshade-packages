import { describe, expect, it, vi, beforeEach } from 'vitest';

const mockCreateClient = vi.fn((..._args: unknown[]) => ({ from: vi.fn() }));

vi.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]) => mockCreateClient(...args),
}));

describe('createServiceClient', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('defaults persistSession and autoRefreshToken to false while forwarding schema options', async () => {
    const { createServiceClient } = await import('../server');
    createServiceClient('https://example.supabase.co', 'service-role-key', {
      db: { schema: 'tracker' },
    });

    expect(mockCreateClient).toHaveBeenCalledTimes(1);
    expect(mockCreateClient).toHaveBeenCalledWith(
      'https://example.supabase.co',
      'service-role-key',
      {
        db: { schema: 'tracker' },
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
      }
    );
  });

  it('allows caller auth options to override defaults and throws on missing credentials', async () => {
    const { createServiceClient } = await import('../index');
    createServiceClient('https://example.supabase.co', 'service-role-key', {
      auth: { detectSessionInUrl: false, autoRefreshToken: true },
    });

    expect(mockCreateClient).toHaveBeenCalledWith(
      'https://example.supabase.co',
      'service-role-key',
      {
        auth: {
          persistSession: false,
          autoRefreshToken: true,
          detectSessionInUrl: false,
        },
      }
    );

    expect(() => createServiceClient('', 'service-role-key')).toThrow(
      /Missing supabaseUrl or supabaseKey/
    );
    expect(() => createServiceClient('https://example.supabase.co', '')).toThrow(
      /Missing supabaseUrl or supabaseKey/
    );
  });
});
