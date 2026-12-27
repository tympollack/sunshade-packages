import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SSO_DOMAIN,
  buildOrphanedChunkDeletions,
  emitCookieSizeWarning,
  findOrphanedAuthTokenChunks,
  prepareSetAllCookies,
} from '../cookies';
import { createBrowserClient } from '../browser';
import { createServerClient } from '../server';
import { assertSunshadeCookieBudget, measureSunshadeCookieBudget } from '../testing';


interface SsrCookieTestProbe {
  __ssrCookies: {
    setAll: (
      cookies: Array<{ name: string; value: string; options: Record<string, unknown> }>,
      options: object
    ) => Promise<void> | void;
  };
}

const { mockCreateSSRServerClient, mockCreateSSRBrowserClient } = vi.hoisted(() => ({
  mockCreateSSRServerClient: vi.fn((_url: string, _key: string, opts: { cookies: unknown; cookieOptions: unknown }) => ({
    __ssrCookies: opts.cookies,
    __cookieOptions: opts.cookieOptions,
  })),
  mockCreateSSRBrowserClient: vi.fn((_url: string, _key: string, opts: { cookies: unknown; cookieOptions: unknown }) => ({
    __ssrCookies: opts.cookies,
    __cookieOptions: opts.cookieOptions,
  })),
}));

vi.mock('@supabase/ssr', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@supabase/ssr')>();
  return {
    ...actual,
    createServerClient: mockCreateSSRServerClient,
    createBrowserClient: mockCreateSSRBrowserClient,
  };
});

describe('@digitalcanopy/supabase cookie chunk cleanup & budget guards', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('identifies orphaned sb-*-auth-token.<index> chunks when session shrinks to .0', () => {
    const existing = Array.from({ length: 50 }, (_, idx) => ({
      name: `sb-rweehb123-auth-token.${idx}`,
      value: `chunk-${idx}`,
    }));
    existing.push(
      { name: 'sb-otherproject-auth-token.1', value: 'other' },
      { name: 'sb-rweehb123-auth-token-code-verifier', value: 'pkce' },
      { name: 'sunshade_theme', value: 'dark' }
    );

    const orphaned = findOrphanedAuthTokenChunks(existing, [
      { name: 'sb-rweehb123-auth-token.0' },
    ]);

    expect(orphaned).toHaveLength(49);
    expect(orphaned[0]).toBe('sb-rweehb123-auth-token.1');
    expect(orphaned[48]).toBe('sb-rweehb123-auth-token.49');
    expect(orphaned).not.toContain('sb-rweehb123-auth-token.0');
    expect(orphaned).not.toContain('sb-otherproject-auth-token.1');
    expect(orphaned).not.toContain('sb-rweehb123-auth-token-code-verifier');
  });

  it('does not sweep session chunks on standalone PKCE code-verifier writes', () => {
    const existing = [
      { name: 'sb-rweehb123-auth-token.0', value: 'chunk-0' },
      { name: 'sb-rweehb123-auth-token.1', value: 'chunk-1' },
    ];

    const orphaned = findOrphanedAuthTokenChunks(existing, [
      { name: 'sb-rweehb123-auth-token-code-verifier' },
    ]);

    expect(orphaned).toEqual([]);
  });

  it('server createServerClient keeps unchanged .0 intact when only .1 is updated', async () => {
    const existing = [
      { name: 'sb-rweehbabc-auth-token.0', value: 'unchanged-chunk-0' },
      { name: 'sb-rweehbabc-auth-token.1', value: 'old-chunk-1' },
    ];
    const written: Array<{ name: string; value: string; options: Record<string, unknown> }> = [];

    const client = createServerClient('https://rweehbabc.supabase.co', 'anon-key', {
      host: 'hub.sunshade.icu',
      isSecure: true,
      logger: { warn: vi.fn() },
      cookies: {
        getAll: () => existing,
        setAll: (cookiesToSet) => {
          written.push(...cookiesToSet);
        },
      },
    }) as unknown as SsrCookieTestProbe;

    await client.__ssrCookies.setAll(
      [{ name: 'sb-rweehbabc-auth-token.1', value: 'updated-chunk-1', options: {} }],
      {}
    );

    expect(written).toHaveLength(1);
    expect(written[0].name).toBe('sb-rweehbabc-auth-token.1');
    expect(written[0].value).toBe('updated-chunk-1');
    expect(written[0].options.domain).toBe(SSO_DOMAIN);
  });

  it('server createServerClient expires .1..49 on .sunshade.icu & host-only when unchunked or explicitly removed', async () => {
    const existing = Array.from({ length: 50 }, (_, idx) => ({
      name: `sb-rweehbabc-auth-token.${idx}`,
      value: `val-${idx}`,
    }));
    const written: Array<{ name: string; value: string; options: Record<string, unknown> }> = [];

    const client = createServerClient('https://rweehbabc.supabase.co', 'anon-key', {
      host: 'hub.sunshade.icu',
      isSecure: true,
      logger: { warn: vi.fn() },
      cookies: {
        getAll: () => existing,
        setAll: (cookiesToSet) => {
          written.push(...cookiesToSet);
        },
      },
    }) as unknown as SsrCookieTestProbe;

    // Simulate SDK shrink: writes .0 and explicitly removes .1..49 (host-only + domain)
    const sdkRemovals = Array.from({ length: 49 }, (_, idx) => ({
      name: `sb-rweehbabc-auth-token.${idx + 1}`,
      value: '',
      options: { maxAge: 0 },
    }));

    await client.__ssrCookies.setAll(
      [
        {
          name: 'sb-rweehbabc-auth-token.0',
          value: 'compact-jwt-session-payload',
          options: { domain: SSO_DOMAIN },
        },
        ...sdkRemovals,
      ],
      {}
    );

    const activeZero = written.filter((c) => c.name === 'sb-rweehbabc-auth-token.0');
    expect(activeZero).toHaveLength(1);
    expect(activeZero[0].value).toBe('compact-jwt-session-payload');
    expect(activeZero[0].options.domain).toBe(SSO_DOMAIN);
    expect(activeZero[0].options.maxAge).toBeUndefined();

    // 49 orphaned chunks * 2 scopes (host-only + .sunshade.icu) = 98 deletion writes
    const deletions = written.filter((c) => c.name !== 'sb-rweehbabc-auth-token.0');
    expect(deletions).toHaveLength(98);

    for (let idx = 1; idx <= 49; idx++) {
      const name = `sb-rweehbabc-auth-token.${idx}`;
      const entries = deletions.filter((c) => c.name === name);
      expect(entries).toHaveLength(2);
      expect(entries.some((e) => e.options.domain === undefined && e.options.maxAge === 0)).toBe(true);
      expect(entries.some((e) => e.options.domain === SSO_DOMAIN && e.options.maxAge === 0)).toBe(true);
    }
  });

  it('preserves host-only deletion scope and omits cookieOptions.name on individual chunk writes', () => {
    const writes = prepareSetAllCookies(
      [
        { name: 'sb-custom-auth-token.0', value: 'part0', options: { domain: SSO_DOMAIN } },
        { name: 'sb-custom-auth-token.1', value: 'part1', options: { domain: SSO_DOMAIN } },
        { name: 'sb-custom-auth-token.2', value: '', options: { maxAge: 0 } }, // host-only from SDK
        { name: 'sb-custom-auth-token.2', value: '', options: { maxAge: 0, domain: SSO_DOMAIN } },
      ],
      [],
      {
        isServer: true,
        isSunShadeDomain: true,
        isSecure: true,
        logger: { warn: vi.fn() },
        cookieOptions: { name: 'sb-custom-auth-token', domain: SSO_DOMAIN },
      }
    );

    const part0 = writes.find((c) => c.name === 'sb-custom-auth-token.0')!;
    const part1 = writes.find((c) => c.name === 'sb-custom-auth-token.1')!;
    expect((part0.options as Record<string, unknown>).name).toBeUndefined();
    expect((part1.options as Record<string, unknown>).name).toBeUndefined();

    const chunk2Deletions = writes.filter((c) => c.name === 'sb-custom-auth-token.2');
    expect(chunk2Deletions).toHaveLength(2);
    expect(chunk2Deletions.some((d) => d.options.domain === undefined && d.options.maxAge === 0)).toBe(true);
    expect(chunk2Deletions.some((d) => d.options.domain === SSO_DOMAIN && d.options.maxAge === 0)).toBe(true);
  });

  it('browser createBrowserClient sweeps stale chunks in document.cookie on .sunshade.icu', async () => {
    const cookieWrites: string[] = [];
    const mockDocument = {
      get cookie() {
        return Array.from({ length: 5 }, (_, i) => `sb-proj1-auth-token.${i}=chunk${i}`).join('; ');
      },
      set cookie(val: string) {
        cookieWrites.push(val);
      },
    };
    vi.stubGlobal('window', {
      location: { hostname: 'avatar.sunshade.icu', protocol: 'https:' },
    });
    vi.stubGlobal('document', mockDocument);

    const client = createBrowserClient('https://proj1.supabase.co', 'anon-key') as unknown as SsrCookieTestProbe;
    await client.__ssrCookies.setAll(
      [{ name: 'sb-proj1-auth-token.0', value: 'fresh-session', options: {} }],
      {}
    );

    // 4 orphaned chunks * 2 scopes + 1 write for .0 = 9 cookie assignments
    expect(cookieWrites).toHaveLength(9);
    const activeWrite = cookieWrites.find((c) => c.startsWith('sb-proj1-auth-token.0='));
    expect(activeWrite).toContain('sb-proj1-auth-token.0=fresh-session');
    expect(activeWrite).toContain('domain=.sunshade.icu');
    expect(activeWrite).toContain('Secure');

    const chunk1Deletes = cookieWrites.filter((c) => c.startsWith('sb-proj1-auth-token.1='));
    expect(chunk1Deletes).toHaveLength(2);
    expect(chunk1Deletes.some((c) => c.includes('Max-Age=0') && c.includes('domain=.sunshade.icu'))).toBe(true);
    expect(chunk1Deletes.some((c) => c.includes('Max-Age=0') && !c.includes('domain=.sunshade.icu'))).toBe(true);
  });

  it('emits structured telemetry warning without leaking token values when payload exceeds 4 KB', () => {
    const warnSpy = vi.fn();
    const secretToken = 'SECRET_JWT_PAYLOAD_DO_NOT_LOG_' + 'x'.repeat(2400);

    const result = emitCookieSizeWarning(
      [
        { name: 'sb-proj1-auth-token.0', value: secretToken },
        { name: 'sb-proj1-auth-token.1', value: secretToken },
      ],
      { logger: { warn: warnSpy } }
    );

    expect(result.exceeded).toBe(true);
    expect(result.authChunkCount).toBe(2);
    expect(result.totalBytes).toBeGreaterThan(4096);
    expect(warnSpy).toHaveBeenCalledTimes(1);

    const [msg, meta] = warnSpy.mock.calls[0];
    expect(msg).toContain('4KB');
    expect(meta.chunkCount).toBe(2);
    expect(meta.cookies).toHaveLength(2);
    expect(JSON.stringify(meta)).not.toContain('SECRET_JWT_PAYLOAD_DO_NOT_LOG');
  });

  it('does not warn when compact single-chunk session is under 3,800 bytes', () => {
    const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const result = emitCookieSizeWarning([
      { name: 'sb-proj1-auth-token.0', value: 'a'.repeat(1600) },
    ]);
    expect(result.exceeded).toBe(false);
    expect(consoleSpy).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it('assertSunshadeCookieBudget enforces total bytes, cookie count, and single cookie ceiling', () => {
    const okReport = assertSunshadeCookieBudget([
      { name: 'sb-rweehb-auth-token.0', value: 'x'.repeat(1800), domain: '.sunshade.icu' },
    ]);
    expect(okReport.totalCount).toBe(1);
    expect(okReport.totalBytes).toBeLessThan(4096);

    expect(() =>
      assertSunshadeCookieBudget(
        Array.from({ length: 7 }, (_, i) => ({
          name: `sb-rweehb-auth-token.${i}`,
          value: 'abc',
        }))
      )
    ).toThrow(/exceeds max 6/);

    expect(() =>
      assertSunshadeCookieBudget([
        { name: 'sb-rweehb-auth-token.0', value: 'SECRET_VAL_' + 'x'.repeat(3900) },
      ])
    ).toThrow(/exceeds max/);

    try {
      assertSunshadeCookieBudget([
        { name: 'sb-rweehb-auth-token.0', value: 'SUPER_SECRET_TOKEN_' + 'y'.repeat(4200) },
      ]);
      expect.unreachable('should have thrown');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      expect(message).not.toContain('SUPER_SECRET_TOKEN');
      expect(message).toContain('sb-rweehb-auth-token.0');
    }

    const filtered = measureSunshadeCookieBudget(
      [
        { name: 'sb-rweehb-auth-token.0', value: 'abc', domain: '.sunshade.icu' },
        { name: 'other', value: 'x'.repeat(5000), domain: 'example.com' },
      ],
      { domainFilter: '.sunshade.icu' }
    );
    expect(filtered.totalCount).toBe(1);
    expect(filtered.totalBytes).toBeLessThan(100);
  });

  it('buildOrphanedChunkDeletions omits .sunshade.icu on non-SunShade hosts and keeps primary scope last', () => {
    const sunshadeDeletions = buildOrphanedChunkDeletions(['sb-a-auth-token.1'], {
      isSunShadeDomain: true,
      isSecure: true,
    });
    expect(sunshadeDeletions).toHaveLength(2);
    expect(sunshadeDeletions[0].options.domain).toBeUndefined();
    expect(sunshadeDeletions[1].options.domain).toBe(SSO_DOMAIN);

    const localDeletions = buildOrphanedChunkDeletions(['sb-a-auth-token.1'], {
      isSunShadeDomain: false,
      isSecure: false,
    });
    expect(localDeletions).toHaveLength(1);
    expect(localDeletions[0].options.domain).toBeUndefined();

    // Even if SDK supplies only .sunshade.icu deletion, host-only complement is ordered before it
    const orderedSunshade = prepareSetAllCookies(
      [{ name: 'sb-a-auth-token.1', value: '', options: { maxAge: 0, domain: SSO_DOMAIN } }],
      [],
      { isServer: true, isSunShadeDomain: true, isSecure: true }
    );
    expect(orderedSunshade).toHaveLength(2);
    expect(orderedSunshade[0].options.domain).toBeUndefined();
    expect(orderedSunshade[1].options.domain).toBe(SSO_DOMAIN);
  });
});
