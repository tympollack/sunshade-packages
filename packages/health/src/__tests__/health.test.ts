import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createHealthRouteHandler,
  extractDigitalCanopyDependencies,
  getLocalDigitalCanopyDependencies,
  pingSupabase,
  readLocalPackageName,
  readLocalPackageVersion,
  resetLocalDependencyCacheForTesting,
  resolveBuildMetadata,
  resolveDeploymentEnvironment,
} from '../index';

describe('@digitalcanopy/health metadata & dependencies', () => {
  afterEach(() => {
    resetLocalDependencyCacheForTesting();
  });

  it('resolves deployment environments across Vercel, staging hosts, and explicit overrides', () => {
    expect(resolveDeploymentEnvironment({ NEXT_PUBLIC_ENVIRONMENT: 'prod' })).toBe('production');
    expect(resolveDeploymentEnvironment({ DEPLOYMENT_ENV: 'stag' })).toBe('staging');
    expect(resolveDeploymentEnvironment({ VERCEL_ENV: 'production' })).toBe('production');
    expect(
      resolveDeploymentEnvironment({ VERCEL_ENV: 'preview' }, 'staging', 'cozy.sunshade.icu')
    ).toBe('staging');
    expect(
      resolveDeploymentEnvironment({ VERCEL_ENV: 'preview' }, 'feat/foo', 'cozy-stag.sunshade.icu')
    ).toBe('staging');
    expect(
      resolveDeploymentEnvironment({ VERCEL_ENV: 'preview' }, 'feat/foo', 'preview-123.vercel.app')
    ).toBe('preview');
    expect(resolveDeploymentEnvironment({ NODE_ENV: 'production' })).toBe('production');
    expect(resolveDeploymentEnvironment({})).toBe('development');
  });

  it('supports both (env, host) and options-object signatures in resolveBuildMetadata', () => {
    const twoArg = resolveBuildMetadata(
      {
        VERCEL: '1',
        VERCEL_ENV: 'preview',
        VERCEL_GIT_COMMIT_SHA: 'abcdef1234567890',
        VERCEL_GIT_COMMIT_REF: 'staging',
        VERCEL_REGION: 'iad1',
        NEXT_PUBLIC_BUILD_TIME: '2026-12-06T04:00:00Z',
      },
      'track-stag.sunshade.icu'
    );

    expect(twoArg).toEqual({
      commitSha: 'abcdef1234567890',
      shortSha: 'abcdef1',
      branch: 'staging',
      environment: 'staging',
      buildTime: '2026-12-06T04:00:00.000Z',
      region: 'iad1',
      provider: 'vercel',
    });

    const objArg = resolveBuildMetadata({
      env: { GITHUB_SHA: '1234567890abcdef', GITHUB_REF_NAME: 'main' },
      buildTime: 'not-a-date',
    });

    expect(objArg).toEqual({
      commitSha: '1234567890abcdef',
      shortSha: '1234567',
      branch: 'main',
      environment: 'development',
      buildTime: null,
      region: null,
      provider: 'custom',
    });
  });

  it('extracts sorted @digitalcanopy/* deps and resolves lockfile versions', () => {
    const telemetry = extractDigitalCanopyDependencies(
      {
        dependencies: {
          react: '^19.0.0',
          '@digitalcanopy/ui': '^0.3.0',
          '@digitalcanopy/health': '^0.1.0',
        },
        devDependencies: {
          '@digitalcanopy/links': '^1.0.1',
          '@digitalcanopy/ui': '^0.1.0',
        },
      },
      {
        packages: {
          'node_modules/@digitalcanopy/ui': { version: '0.3.0' },
          'packages/app/node_modules/@digitalcanopy/links': { version: '1.0.1' },
        },
        dependencies: {
          '@digitalcanopy/health': { version: '0.1.0' },
        },
      }
    );

    expect(telemetry).toEqual({
      digitalCanopy: {
        '@digitalcanopy/health': '^0.1.0',
        '@digitalcanopy/links': '^1.0.1',
        '@digitalcanopy/ui': '^0.3.0',
      },
      resolvedDigitalCanopy: {
        '@digitalcanopy/health': '0.1.0',
        '@digitalcanopy/links': '1.0.1',
        '@digitalcanopy/ui': '0.3.0',
      },
    });
  });

  it('reads local package.json, package-lock.json, and pubspec.yaml metadata', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canopy-health-deps-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'package.json'),
        JSON.stringify({
          name: 'sample-app',
          version: '2.4.0',
          dependencies: { '@digitalcanopy/analytics': '^0.2.0' },
        })
      );
      fs.writeFileSync(
        path.join(tmpDir, 'package-lock.json'),
        JSON.stringify({
          packages: { 'node_modules/@digitalcanopy/analytics': { version: '0.2.0' } },
        })
      );

      expect(readLocalPackageName(tmpDir)).toBe('sample-app');
      expect(readLocalPackageVersion(tmpDir)).toBe('2.4.0');
      expect(getLocalDigitalCanopyDependencies(tmpDir)).toEqual({
        digitalCanopy: { '@digitalcanopy/analytics': '^0.2.0' },
        resolvedDigitalCanopy: { '@digitalcanopy/analytics': '0.2.0' },
      });

      const flutterDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canopy-health-flutter-'));
      try {
        fs.writeFileSync(
          path.join(flutterDir, 'pubspec.yaml'),
          'name: dart_up_client\nversion: 1.5.2+42\n'
        );
        expect(readLocalPackageName(flutterDir)).toBe('dart_up_client');
        expect(readLocalPackageVersion(flutterDir)).toBe('1.5.2+42');
      } finally {
        fs.rmSync(flutterDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('resolves workspace ancestor package-lock.json and hoisted node_modules versions', () => {
    const monorepoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canopy-health-monorepo-'));
    try {
      const appDir = path.join(monorepoDir, 'apps', 'next');
      fs.mkdirSync(appDir, { recursive: true });
      fs.mkdirSync(path.join(monorepoDir, 'node_modules', '@digitalcanopy', 'ui'), {
        recursive: true,
      });

      fs.writeFileSync(
        path.join(appDir, 'package.json'),
        JSON.stringify({
          name: 'next-app',
          version: '0.1.0',
          dependencies: {
            '@digitalcanopy/supabase': '^0.1.0',
            '@digitalcanopy/ui': '^0.4.0',
          },
        })
      );
      fs.writeFileSync(
        path.join(monorepoDir, 'package-lock.json'),
        JSON.stringify({
          packages: {
            'node_modules/@digitalcanopy/supabase': { version: '0.1.0' },
          },
        })
      );
      fs.writeFileSync(
        path.join(monorepoDir, 'node_modules', '@digitalcanopy', 'ui', 'package.json'),
        JSON.stringify({ name: '@digitalcanopy/ui', version: '0.4.0' })
      );

      expect(getLocalDigitalCanopyDependencies(appDir)).toEqual({
        digitalCanopy: {
          '@digitalcanopy/supabase': '^0.1.0',
          '@digitalcanopy/ui': '^0.4.0',
        },
        resolvedDigitalCanopy: {
          '@digitalcanopy/supabase': '0.1.0',
          '@digitalcanopy/ui': '0.4.0',
        },
      });
    } finally {
      fs.rmSync(monorepoDir, { recursive: true, force: true });
    }
  });

  it('prefers nested workspace copy over root, ignores sibling-only lock entries, and follows workspace links', () => {
    const monorepoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canopy-health-ws-'));
    try {
      const appDir = path.join(monorepoDir, 'apps', 'web');
      fs.mkdirSync(path.join(appDir, 'node_modules', '@digitalcanopy', 'ui'), {
        recursive: true,
      });
      fs.mkdirSync(path.join(monorepoDir, 'node_modules', '@digitalcanopy', 'ui'), {
        recursive: true,
      });

      fs.writeFileSync(
        path.join(appDir, 'package.json'),
        JSON.stringify({
          name: 'web-app',
          version: '1.0.0',
          dependencies: {
            '@digitalcanopy/ui': '^2.0.0',
            '@digitalcanopy/links': '^1.0.0',
            '@digitalcanopy/cadence': '*',
          },
        })
      );
      fs.writeFileSync(
        path.join(monorepoDir, 'package-lock.json'),
        JSON.stringify({
          packages: {
            'node_modules/@digitalcanopy/ui': { version: '1.0.0' },
            'apps/web/node_modules/@digitalcanopy/ui': { version: '2.0.0' },
            'apps/other/node_modules/@digitalcanopy/links': { version: '1.5.0' },
            'node_modules/@digitalcanopy/cadence': {
              resolved: 'packages/cadence',
              link: true,
            },
            'packages/cadence': { version: '0.1.1' },
          },
        })
      );
      fs.writeFileSync(
        path.join(monorepoDir, 'node_modules', '@digitalcanopy', 'ui', 'package.json'),
        JSON.stringify({ name: '@digitalcanopy/ui', version: '1.0.0' })
      );
      fs.writeFileSync(
        path.join(appDir, 'node_modules', '@digitalcanopy', 'ui', 'package.json'),
        JSON.stringify({ name: '@digitalcanopy/ui', version: '2.0.0' })
      );

      expect(getLocalDigitalCanopyDependencies(appDir)).toEqual({
        digitalCanopy: {
          '@digitalcanopy/cadence': '*',
          '@digitalcanopy/links': '^1.0.0',
          '@digitalcanopy/ui': '^2.0.0',
        },
        resolvedDigitalCanopy: {
          '@digitalcanopy/cadence': '0.1.1',
          '@digitalcanopy/ui': '2.0.0',
        },
      });
    } finally {
      fs.rmSync(monorepoDir, { recursive: true, force: true });
    }
  });
});

describe('@digitalcanopy/health Supabase ping & route handler', () => {
  it('pings Supabase PostgREST cleanly and handles unconfigured/error/blank-override cases', async () => {
    const unconfigured = await pingSupabase({ env: {} });
    expect(unconfigured).toEqual({ status: 'up', latencyMs: 0, configured: false });

    const fetchBlankFallback = vi.fn(async () => new Response(null, { status: 200 }));
    const fallbackResult = await pingSupabase({
      env: {
        SUPABASE_URL: '   ',
        NEXT_PUBLIC_SUPABASE_URL: 'https://fallback.supabase.co',
        SUPABASE_ANON_KEY: '',
        NEXT_PUBLIC_SUPABASE_ANON_KEY: 'pub-anon',
      },
      fetchImpl: fetchBlankFallback as unknown as typeof fetch,
    });
    expect(fallbackResult.configured).toBe(true);
    expect(fallbackResult.status).toBe('up');
    expect(fetchBlankFallback).toHaveBeenCalledWith(
      'https://fallback.supabase.co/rest/v1/',
      expect.objectContaining({
        method: 'HEAD',
        headers: { apikey: 'pub-anon' },
      })
    );

    const fetchOk = vi.fn(async () => new Response(null, { status: 401 }));
    const upResult = await pingSupabase({
      url: 'https://example.supabase.co/',
      anonKey: 'anon-123',
      fetchImpl: fetchOk as unknown as typeof fetch,
    });
    expect(upResult.status).toBe('up');
    expect(upResult.configured).toBe(true);
    expect(upResult.statusCode).toBe(401);
    expect(fetchOk).toHaveBeenCalledWith(
      'https://example.supabase.co/rest/v1/',
      expect.objectContaining({
        method: 'HEAD',
        headers: { apikey: 'anon-123' },
      })
    );

    const fetchFail = vi.fn(async () => {
      throw new Error('ECONNREFUSED');
    });
    const downResult = await pingSupabase({
      url: 'https://example.supabase.co',
      fetchImpl: fetchFail as unknown as typeof fetch,
    });
    expect(downResult.status).toBe('down');
    expect(downResult.error).toBe('ECONNREFUSED');
  });

  it('gates metrics on x-health-token and emits canonical HealthCheckResponse', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canopy-health-handler-'));
    try {
      fs.writeFileSync(
        path.join(tmpDir, 'package.json'),
        JSON.stringify({
          name: 'cozy',
          version: '1.3.0',
          dependencies: { '@digitalcanopy/ui': '^0.3.0' },
        })
      );

      const getMetrics = vi.fn(async () => ({ activeUsers: 14 }));
      const handler = createHealthRouteHandler({
        appId: 'cozy',
        displayName: 'Cozy Social',
        rootDir: tmpDir,
        env: {
          VERCEL: '1',
          VERCEL_ENV: 'production',
          VERCEL_GIT_COMMIT_SHA: '9988776655443322',
          VERCEL_GIT_COMMIT_REF: 'main',
          NEXT_PUBLIC_BUILD_TIME: '2026-12-06T00:00:00Z',
          INTERNAL_HEALTH_TOKEN: 'secret-health-token',
          SUPABASE_URL: 'https://db.example.supabase.co',
        },
        supabase: {
          fetchImpl: (async () => new Response(null, { status: 200 })) as unknown as typeof fetch,
        },
        getChecks: () => ({
          ledger: { status: 'up', latencyMs: 2 },
        }),
        getMetrics,
        getExtraFields: () => ({
          appId: 'should-not-overwrite-core',
          customFlag: true,
        }),
      });

      const unauthRes = await handler(
        new Request('https://cozy.sunshade.icu/api/health', {
          headers: { host: 'cozy.sunshade.icu' },
        })
      );
      expect(unauthRes.status).toBe(200);
      expect(unauthRes.headers.get('cache-control')).toBe('no-store, no-cache, must-revalidate');
      expect(unauthRes.headers.get('access-control-allow-origin')).toBe('*');

      const unauthBody = await unauthRes.json();
      expect(unauthBody).toMatchObject({
        status: 'healthy',
        appId: 'cozy',
        displayName: 'Cozy Social',
        version: '1.3.0',
        customFlag: true,
        build: {
          commitSha: '9988776655443322',
          shortSha: '9988776',
          branch: 'main',
          environment: 'production',
          provider: 'vercel',
        },
        dependencies: {
          digitalCanopy: { '@digitalcanopy/ui': '^0.3.0' },
        },
        checks: {
          database: { status: 'up' },
          ledger: { status: 'up', latencyMs: 2 },
        },
      });
      expect(unauthBody.metrics).toBeUndefined();
      expect(getMetrics).not.toHaveBeenCalled();

      const authRes = await handler(
        new Request('https://cozy.sunshade.icu/api/health', {
          headers: {
            host: 'cozy.sunshade.icu',
            'x-health-token': 'secret-health-token',
          },
        })
      );
      const authBody = await authRes.json();
      expect(authRes.status).toBe(200);
      expect(getMetrics).toHaveBeenCalledTimes(1);
      expect(authBody.metrics).toMatchObject({
        activeUsers: 14,
        memoryUsageMB: expect.any(Number),
        cpuPercent: expect.any(Number),
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('marks degraded (200) or unhealthy (503) when checks are down', async () => {
    const degradedHandler = createHealthRouteHandler({
      appId: 'valerie',
      displayName: 'Project Valerie',
      env: {},
      supabase: {
        url: 'https://db.example.supabase.co',
        fetchImpl: (async () => new Response(null, { status: 503 })) as unknown as typeof fetch,
      },
    });
    const degradedRes = await degradedHandler(new Request('http://localhost/api/health'));
    expect(degradedRes.status).toBe(200);
    expect((await degradedRes.json()).status).toBe('degraded');

    const unhealthyHandler = createHealthRouteHandler({
      appId: 'valerie',
      displayName: 'Project Valerie',
      env: {},
      supabase: {
        url: 'https://db.example.supabase.co',
        fetchImpl: (async () => new Response(null, { status: 503 })) as unknown as typeof fetch,
      },
      criticalChecks: ['database'],
    });
    const unhealthyRes = await unhealthyHandler(new Request('http://localhost/api/health'));
    expect(unhealthyRes.status).toBe(503);
    expect((await unhealthyRes.json()).status).toBe('unhealthy');
  });

  it('omits database check when Supabase is not configured', async () => {
    const handler = createHealthRouteHandler({
      appId: 'static-app',
      displayName: 'Static App',
      env: {},
    });

    const res = await handler(new Request('http://localhost/api/health'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe('healthy');
    expect(body.checks).toBeUndefined();
  });

  it('returns 503 when a critical custom check via getChecks is down', async () => {
    const handler = createHealthRouteHandler({
      appId: 'gateway-app',
      displayName: 'Gateway App',
      env: {},
      supabase: false,
      criticalChecks: ['gateway'],
      getChecks: () => ({
        gateway: { status: 'down', latencyMs: 12 },
      }),
    });

    const res = await handler(new Request('http://localhost/api/health'));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.status).toBe('unhealthy');
    expect(body.checks).toEqual({
      gateway: { status: 'down', latencyMs: 12 },
    });
  });
});
