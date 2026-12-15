import { describe, expect, it, vi } from 'vitest';
import type { CookieOptions } from '@supabase/ssr';
import { applySetCookiesToHeaders, createServerClient } from '../server';
import { SSO_DOMAIN } from '../cookies';

interface StoredCookie {
  name: string;
  value: string;
  domain?: string;
}

/**
 * Simulates a dual-scope browser cookie jar (`host` + `.sunshade.icu`) and a Next.js
 * `ResponseCookies.set(name, value, options)` store where `options.name` would override `name`.
 */
function createDualScopeCookieJar(initial: StoredCookie[] = []) {
  const jar: StoredCookie[] = [...initial];
  const responseLog: Array<{ name: string; value: string; options: CookieOptions }> = [];

  function applyCookieWrite(name: string, value: string, options: CookieOptions & { name?: string }) {
    // Emulate Next.js ResponseCookies.set merging options.name over name
    const effectiveName = options.name ?? name;
    const targetDomain = options.domain;
    const isDelete = options.maxAge === 0 || value === '';

    responseLog.push({ name: effectiveName, value, options });

    const idx = jar.findIndex(
      (c) => c.name === effectiveName && c.domain === targetDomain
    );
    if (isDelete) {
      if (idx !== -1) jar.splice(idx, 1);
    } else if (idx !== -1) {
      jar[idx] = { name: effectiveName, value, domain: targetDomain };
    } else {
      jar.push({ name: effectiveName, value, domain: targetDomain });
    }
  }

  return {
    jar,
    responseLog,
    getAll: () => jar.map(({ name, value }) => ({ name, value })),
    setAll: (cookiesToSet: Array<{ name: string; value: string; options: CookieOptions }>) => {
      for (const c of cookiesToSet) {
        applyCookieWrite(c.name, c.value, c.options);
      }
    },
  };
}

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

describe('Real @supabase/ssr integration across requests', () => {
  it('preserves unchanged .0 when a 2-chunk session updates only .1, then cleans up both scopes when shrunk', async () => {
    const cookieJar = createDualScopeCookieJar([
      // Pre-existing legacy host-only tail chunk that must be evicted on shrink
      { name: 'sb-rweehb-auth-token.2', value: 'stale-host-tail', domain: undefined },
      { name: 'sb-rweehb-auth-token.2', value: 'stale-domain-tail', domain: SSO_DOMAIN },
    ]);

    const largeClaimA = 'A'.repeat(2500);
    const largeClaimB = 'B'.repeat(100);
    const userPayload1 = {
      id: 'user-1',
      aud: 'authenticated',
      role: 'authenticated',
      email: 'citizen@sunshade.icu',
      user_metadata: { noteA: largeClaimA, noteB: largeClaimB },
    };
    const jwt1 = makeFakeJwt({ sub: 'user-1', exp: Math.floor(Date.now() / 1000) + 3600 });

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/auth/v1/user') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body || '{}'));
        return new Response(
          JSON.stringify({
            ...userPayload1,
            user_metadata: body.data?.clearAll ? {} : { ...userPayload1.user_metadata, ...(body.data ?? {}) },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/auth/v1/user')) {
        return new Response(JSON.stringify(userPayload1), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({}), { status: 200 });
    });

    const warnSpy = vi.fn();

    // Request 1: write 2-chunk session via real @supabase/ssr -> evicts both host-only and .sunshade.icu .2
    const server1 = createServerClient('https://rweehb.supabase.co', 'anon-key', {
      host: 'hub.sunshade.icu',
      isSecure: true,
      logger: { warn: warnSpy },
      global: { fetch: fetchMock as unknown as typeof fetch },
      cookies: {
        getAll: cookieJar.getAll,
        setAll: cookieJar.setAll,
      },
    });

    await server1.auth.setSession({
      access_token: jwt1,
      refresh_token: 'refresh-1',
    });

    expect(cookieJar.jar.filter((c) => c.name === 'sb-rweehb-auth-token.2')).toHaveLength(0);
    const chunk0AfterReq1 = cookieJar.jar.find((c) => c.name === 'sb-rweehb-auth-token.0');
    const chunk1AfterReq1 = cookieJar.jar.find((c) => c.name === 'sb-rweehb-auth-token.1');
    expect(chunk0AfterReq1?.domain).toBe(SSO_DOMAIN);
    expect(chunk1AfterReq1?.domain).toBe(SSO_DOMAIN);
    expect(warnSpy).toHaveBeenCalled();

    // Request 2: partial update that changes only the tail of user_metadata (so .1 changes while .0 is unchanged)
    cookieJar.responseLog.length = 0;
    const server2 = createServerClient('https://rweehb.supabase.co', 'anon-key', {
      host: 'hub.sunshade.icu',
      isSecure: true,
      logger: { warn: warnSpy },
      global: { fetch: fetchMock as unknown as typeof fetch },
      cookies: {
        getAll: cookieJar.getAll,
        setAll: cookieJar.setAll,
      },
    });

    const { error: updateErr } = await server2.auth.updateUser({
      data: { noteB: 'C'.repeat(100) },
    });
    expect(updateErr).toBeNull();

    // Confirm @supabase/ssr omitted .0 from setAll and only wrote .1, while .0 stayed intact in the jar
    expect(cookieJar.responseLog.map((c) => c.name)).toEqual(['sb-rweehb-auth-token.1']);
    const chunk0AfterReq2 = cookieJar.jar.find((c) => c.name === 'sb-rweehb-auth-token.0');
    const chunk1AfterReq2 = cookieJar.jar.find((c) => c.name === 'sb-rweehb-auth-token.1');
    expect(chunk0AfterReq2?.value).toBe(chunk0AfterReq1?.value);
    expect(chunk1AfterReq2).toBeDefined();
    expect(chunk1AfterReq2?.value).not.toBe(chunk1AfterReq1?.value);

    // Request 3: confirm full session still restores cleanly from the cookie jar
    const server3 = createServerClient('https://rweehb.supabase.co', 'anon-key', {
      host: 'hub.sunshade.icu',
      isSecure: true,
      global: { fetch: fetchMock as unknown as typeof fetch },
      cookies: {
        getAll: cookieJar.getAll,
        setAll: cookieJar.setAll,
      },
    });
    const { data: sessionData } = await server3.auth.getSession();
    expect(sessionData.session?.user?.user_metadata?.noteB).toBe('C'.repeat(100));

    // Request 4: shrink session down to single unchunked cookie -> .1 must be evicted
    const server4 = createServerClient('https://rweehb.supabase.co', 'anon-key', {
      host: 'hub.sunshade.icu',
      isSecure: true,
      global: { fetch: fetchMock as unknown as typeof fetch },
      cookies: {
        getAll: cookieJar.getAll,
        setAll: cookieJar.setAll,
      },
    });
    await server4.auth.updateUser({ data: { clearAll: true } });
    expect(cookieJar.jar.filter((c) => c.name === 'sb-rweehb-auth-token.1')).toHaveLength(0);
    expect(cookieJar.jar.find((c) => c.name === 'sb-rweehb-auth-token')?.domain).toBe(SSO_DOMAIN);
  });

  it('keeps numbered chunks separate when custom cookieOptions.name is configured', async () => {
    const cookieJar = createDualScopeCookieJar();
    const bigMeta = { blob: 'Z'.repeat(3500) };
    const jwt = makeFakeJwt({ sub: 'user-2', exp: Math.floor(Date.now() / 1000) + 3600 });

    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: 'user-2',
          aud: 'authenticated',
          role: 'authenticated',
          email: 'custom@sunshade.icu',
          user_metadata: bigMeta,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    const server = createServerClient('https://rweehb.supabase.co', 'anon-key', {
      host: 'hub.sunshade.icu',
      isSecure: true,
      logger: { warn: vi.fn() },
      cookieOptions: { name: 'sb-custom-auth-token' },
      global: { fetch: fetchMock as unknown as typeof fetch },
      cookies: {
        getAll: cookieJar.getAll,
        setAll: cookieJar.setAll,
      },
    });

    await server.auth.setSession({ access_token: jwt, refresh_token: 'refresh-2' });

    const names = cookieJar.jar.map((c) => c.name);
    expect(names).toContain('sb-custom-auth-token.0');
    expect(names).toContain('sb-custom-auth-token.1');
    expect(names).not.toContain('sb-custom-auth-token');
  });

  it('clears session cookies on preview hosts and custom domains in a name-keyed ResponseCookies store', async () => {
    function createNameKeyedResponseStore(initial: StoredCookie[]) {
      const jar: StoredCookie[] = [...initial];
      const finalResponseHeaders = new Map<string, { value: string; options: CookieOptions }>();
      return {
        jar,
        finalResponseHeaders,
        getAll: () => jar.map(({ name, value }) => ({ name, value })),
        setAll: (cookiesToSet: Array<{ name: string; value: string; options: CookieOptions }>) => {
          // Emulate Next.js ResponseCookies: Map keyed by cookie name keeps only the LAST write
          for (const c of cookiesToSet) {
            finalResponseHeaders.set(c.name, { value: c.value, options: c.options });
          }
          for (const [name, { value, options }] of finalResponseHeaders.entries()) {
            const isDelete = options.maxAge === 0 || value === '';
            const idx = jar.findIndex((item) => item.name === name && item.domain === options.domain);
            if (isDelete && idx !== -1) {
              jar.splice(idx, 1);
            }
          }
        },
      };
    }

    const jwt = makeFakeJwt({ sub: 'user-3', exp: Math.floor(Date.now() / 1000) + 3600 });
    const sessionValue = `base64-${Buffer.from(
      JSON.stringify({
        access_token: jwt,
        refresh_token: 'refresh-3',
        user: { id: 'user-3', aud: 'authenticated' },
      })
    ).toString('base64url')}`;

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }));

    // 1) Preview host (e.g. cozy-sunshade.vercel.app): host-only cookie must NOT get overwritten by .sunshade.icu
    const previewStore = createNameKeyedResponseStore([
      { name: 'sb-proj-auth-token', value: sessionValue, domain: undefined },
    ]);
    const previewServer = createServerClient('https://proj.supabase.co', 'anon-key', {
      host: 'cozy-sunshade.vercel.app',
      isSecure: true,
      global: { fetch: fetchMock as unknown as typeof fetch },
      cookies: {
        getAll: previewStore.getAll,
        setAll: previewStore.setAll,
      },
    });
    await previewServer.auth.signOut({ scope: 'local' });

    const previewFinal = previewStore.finalResponseHeaders.get('sb-proj-auth-token');
    expect(previewFinal?.options.maxAge).toBe(0);
    expect(previewFinal?.options.domain).toBeUndefined();
    expect(previewStore.jar).toHaveLength(0);

    // 2) Custom domain outside SunShade (e.g. votary.app): final emitted deletion keeps domain: 'votary.app'
    const customStore = createNameKeyedResponseStore([
      { name: 'sb-proj-auth-token', value: sessionValue, domain: 'votary.app' },
      { name: 'sb-proj-auth-token', value: sessionValue, domain: undefined },
    ]);
    const customServer = createServerClient('https://proj.supabase.co', 'anon-key', {
      host: 'votary.app',
      isSecure: true,
      cookieOptions: { domain: 'votary.app' },
      global: { fetch: fetchMock as unknown as typeof fetch },
      cookies: {
        getAll: customStore.getAll,
        setAll: customStore.setAll,
      },
    });
    await customServer.auth.signOut({ scope: 'local' });

    const customFinal = customStore.finalResponseHeaders.get('sb-proj-auth-token');
    expect(customFinal?.options.maxAge).toBe(0);
    expect(customFinal?.options.domain).toBe('votary.app');
    expect(customStore.jar.filter((c) => c.domain === 'votary.app')).toHaveLength(0);
  });

  it('evicts legacy host-only tail chunks on custom domains when shrinking via applySetCookiesToHeaders', async () => {
    const jar: StoredCookie[] = [];
    const emittedSetCookieHeaders: string[] = [];

    function parseSetCookie(header: string) {
      const segments = header.split(';').map((s) => s.trim());
      const [nv, ...attrs] = segments;
      const eq = nv.indexOf('=');
      const name = decodeURIComponent(nv.slice(0, eq));
      const value = decodeURIComponent(nv.slice(eq + 1));
      let domain: string | undefined;
      let maxAge: number | undefined;
      for (const attr of attrs) {
        const [k, v] = attr.split('=');
        if (k.toLowerCase() === 'domain') domain = v;
        if (k.toLowerCase() === 'max-age') maxAge = Number(v);
      }
      return { name, value, domain, maxAge };
    }

    const headersAdapter = {
      append: (headerName: string, headerValue: string) => {
        if (headerName.toLowerCase() !== 'set-cookie') return;
        emittedSetCookieHeaders.push(headerValue);
        const parsed = parseSetCookie(headerValue);
        const isDelete = parsed.maxAge === 0 || parsed.value === '';
        const idx = jar.findIndex((c) => c.name === parsed.name && c.domain === parsed.domain);
        if (isDelete) {
          if (idx !== -1) jar.splice(idx, 1);
        } else if (idx !== -1) {
          jar[idx] = { name: parsed.name, value: parsed.value, domain: parsed.domain };
        } else {
          jar.push({ name: parsed.name, value: parsed.value, domain: parsed.domain });
        }
      },
      set: vi.fn(),
    };

    const jwt = makeFakeJwt({ sub: 'user-4', exp: Math.floor(Date.now() / 1000) + 3600 });
    let activeMeta: Record<string, string> = { blob: 'A'.repeat(2500), tail: 'B'.repeat(2500) };

    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        activeMeta = { compact: 'ok' };
      }
      return new Response(
        JSON.stringify({
          id: 'user-4',
          aud: 'authenticated',
          role: 'authenticated',
          email: 'custom-shrink@votary.app',
          user_metadata: activeMeta,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });

    const createClient = () =>
      createServerClient('https://proj.supabase.co', 'anon-key', {
        host: 'votary.app',
        isSecure: true,
        logger: { warn: vi.fn() },
        cookieOptions: { domain: 'votary.app' },
        global: { fetch: fetchMock as unknown as typeof fetch },
        cookies: {
          getAll: () => jar.map(({ name, value }) => ({ name, value })),
          setAll: (cookiesToSet, cacheHeaders) => {
            applySetCookiesToHeaders(headersAdapter, cookiesToSet, cacheHeaders);
          },
        },
      });

    // Establish 3-chunk session on votary.app, then add a leftover host-only .2 from pre-migration
    await createClient().auth.setSession({ access_token: jwt, refresh_token: 'refresh-4' });
    const domainChunk2 = jar.find((c) => c.name === 'sb-proj-auth-token.2');
    expect(domainChunk2).toBeDefined();
    jar.push({ name: 'sb-proj-auth-token.2', value: domainChunk2!.value, domain: undefined });

    // Shrink session down to single unchunked cookie -> both votary.app and host-only .2 must be deleted
    emittedSetCookieHeaders.length = 0;
    const { error } = await createClient().auth.updateUser({ data: { compact: 'ok' } });
    expect(error).toBeNull();

    expect(jar.filter((c) => c.name === 'sb-proj-auth-token.2')).toHaveLength(0);
    expect(jar.filter((c) => c.name === 'sb-proj-auth-token.1')).toHaveLength(0);
    expect(jar.filter((c) => c.name === 'sb-proj-auth-token.0')).toHaveLength(0);
    expect(jar.find((c) => c.name === 'sb-proj-auth-token')?.domain).toBe('votary.app');

    const chunk2Headers = emittedSetCookieHeaders.filter((h) => h.startsWith('sb-proj-auth-token.2='));
    expect(chunk2Headers.some((h) => h.includes('Domain=votary.app') && h.includes('Max-Age=0'))).toBe(true);
    expect(chunk2Headers.some((h) => !h.includes('Domain=') && h.includes('Max-Age=0'))).toBe(true);
  });
});
