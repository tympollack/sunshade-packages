import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  applyCspNonce,
  buildContentSecurityPolicy,
  createCspNonce,
  createSunshadeCspDirectives,
} from '../csp';
import { buildSecurityHeaders, renderCloudflarePagesHeaders } from '../headers';
import { createNextSecurityHeaders } from '../next';
import { auditPublicEnv } from '../env';
import { scanTextForExposedSecrets } from '../secrets';
import { scanPathsForExposedSecrets } from '../scan';

describe('@digitalcanopy/security CSP builders', () => {
  it('builds deterministic CSP strings with quoted keywords', () => {
    const policy = buildContentSecurityPolicy({
      'object-src': ['none'],
      'default-src': ['self'],
      'script-src': ['self', 'https://cdn.example.com'],
      'upgrade-insecure-requests': true,
    });

    expect(policy).toBe(
      "default-src 'self'; script-src 'self' https://cdn.example.com; object-src 'none'; upgrade-insecure-requests"
    );
  });

  it('creates a restrictive SunShade production baseline', () => {
    const directives = createSunshadeCspDirectives({ environment: 'production' });
    const policy = buildContentSecurityPolicy(directives);

    expect(policy).toContain("default-src 'self'");
    expect(policy).toContain("script-src 'self'");
    expect(policy).not.toContain("script-src 'self' 'unsafe-inline'");
    expect(policy).toContain("style-src 'self' 'unsafe-inline'");
    expect(policy).toContain("connect-src 'self' https://*.supabase.co wss://*.supabase.co");
    expect(policy).toContain('upgrade-insecure-requests');
  });

  it('merges app-specific connect-src additions without duplicates', () => {
    const directives = createSunshadeCspDirectives({
      environment: 'production',
      additionalConnectSrc: ['https://api.example.com', 'https://api.example.com'],
    });

    expect(directives['connect-src']).toEqual([
      "'self'",
      'https://*.supabase.co',
      'wss://*.supabase.co',
      'https://api.example.com',
    ]);
  });

  it('creates valid random nonces and applies them to script/style directives', () => {
    const nonce = createCspNonce();
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);

    const directives = applyCspNonce(createSunshadeCspDirectives(), nonce, { style: true });
    expect(directives['script-src']).toContain(`'nonce-${nonce}'`);
    expect(directives['style-src']).toContain(`'nonce-${nonce}'`);
    expect(directives['style-src-attr']).toEqual(["'unsafe-inline'"]);

    const policy = buildContentSecurityPolicy(createSunshadeCspDirectives({ scriptNonce: nonce }));
    expect(policy).toContain(`script-src 'self' 'nonce-${nonce}'`);
  });

  it('keeps inline style attributes allowed when a style nonce is present', () => {
    const nonce = 'AbCd+/0123456789==';
    const directives = createSunshadeCspDirectives({
      environment: 'production',
      styleNonce: nonce,
    });

    expect(directives['style-src']).toContain(`'nonce-${nonce}'`);
    expect(directives['style-src']).toContain("'unsafe-inline'");
    expect(directives['style-src-attr']).toEqual(["'unsafe-inline'"]);

    const policy = buildContentSecurityPolicy(directives);
    expect(policy).toContain("style-src-attr 'unsafe-inline'");
  });

  it('seeds nonce-bearing directives from default-src instead of dropping inherited sources', () => {
    const directives = applyCspNonce(
      { 'default-src': ['self', 'https://cdn.example.com'] },
      'AbCd+/0123456789==',
      { style: true }
    );

    expect(directives['script-src']).toEqual([
      "'self'",
      'https://cdn.example.com',
      "'nonce-AbCd+/0123456789=='",
    ]);
    expect(directives['style-src']).toEqual([
      "'self'",
      'https://cdn.example.com',
      "'nonce-AbCd+/0123456789=='",
    ]);
    expect(directives['style-src-attr']).toBeUndefined();
  });

  it('preserves an explicit style-src-attr policy when applying a style nonce', () => {
    const directives = applyCspNonce(
      {
        'style-src': ['self', 'unsafe-inline'],
        'style-src-attr': ['none'],
      },
      'AbCd+/0123456789==',
      { script: false, style: true }
    );

    expect(directives['style-src']).toContain("'nonce-AbCd+/0123456789=='");
    expect(directives['style-src-attr']).toEqual(["'none'"]);
  });

  it('preserves base64 nonce case and padding while rejecting whitespace-bearing sources', () => {
    const directives = applyCspNonce({ 'script-src': ['self'] }, 'AbCd+/0123456789==');
    expect(directives['script-src']).toContain("'nonce-AbCd+/0123456789=='");

    expect(() => buildContentSecurityPolicy({
      'script-src': ['self https://evil.example'],
    })).toThrow(/whitespace/);
  });
});

describe('@digitalcanopy/security response headers', () => {
  it('builds the hardened production header set', () => {
    const headers = buildSecurityHeaders({ environment: 'production' });
    const byKey = new Map(headers.map((header) => [header.key, header.value]));

    expect(byKey.get('Content-Security-Policy')).toContain("frame-ancestors 'self'");
    expect(byKey.get('Strict-Transport-Security')).toBe('max-age=63072000; includeSubDomains; preload');
    expect(byKey.get('X-Content-Type-Options')).toBe('nosniff');
    expect(byKey.get('X-Frame-Options')).toBe('SAMEORIGIN');
    expect(byKey.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(byKey.get('Permissions-Policy')).toBe('camera=(), microphone=(), geolocation=(self)');
  });

  it('supports CSP report-only mode and omits HSTS outside production', () => {
    const headers = buildSecurityHeaders({ environment: 'development', cspReportOnly: true });
    const keys = headers.map((header) => header.key);

    expect(keys).toContain('Content-Security-Policy-Report-Only');
    expect(keys).not.toContain('Content-Security-Policy');
    expect(keys).not.toContain('Strict-Transport-Security');
  });

  it('rejects newline injection in header values', () => {
    expect(() => buildSecurityHeaders({
      additionalHeaders: [{ key: 'X-Test', value: 'one\r\ntwo' }],
    })).toThrow(/newline/);
  });

  it('creates Next.js compatible global header entries with route overrides', () => {
    const entries = createNextSecurityHeaders({
      additionalRoutes: [{
        source: '/reset-password/:path*',
        headers: [{ key: 'Referrer-Policy', value: 'no-referrer' }],
      }],
    });

    expect(entries).toHaveLength(2);
    expect(entries[0].source).toBe('/(.*)');
    expect(entries[1].headers[0].value).toBe('no-referrer');
  });

  it('renders Cloudflare Pages _headers format', () => {
    const output = renderCloudflarePagesHeaders([
      { source: '/*', headers: [{ key: 'X-Content-Type-Options', value: 'nosniff' }] },
    ]);

    expect(output).toBe('/*\n  X-Content-Type-Options: nosniff\n');
  });
});

describe('@digitalcanopy/security public env audit', () => {
  it('flags sensitive public variable names without reporting values', () => {
    const findings = auditPublicEnv({
      NEXT_PUBLIC_SUPABASE_URL: 'https://example.supabase.co',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: 'intentionally-public',
      NEXT_PUBLIC_VAPID_PUBLIC_KEY: 'intentionally-public',
      NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY: 'supersecretvalue',
      NEXT_PUBLIC_RESEND_API_KEY: 'supersecretvalue',
      EXPO_PUBLIC_UPSTASH_TOKEN: 'supersecretvalue',
      VITE_SECRET_KEY: 'supersecretvalue',
    });

    expect(findings.map((finding) => finding.name)).toEqual([
      'EXPO_PUBLIC_UPSTASH_TOKEN',
      'NEXT_PUBLIC_RESEND_API_KEY',
      'NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY',
      'VITE_SECRET_KEY',
    ]);
    expect(findings.find((finding) => finding.name === 'NEXT_PUBLIC_SUPABASE_SERVICE_ROLE_KEY')?.severity).toBe('critical');
    expect(JSON.stringify(findings)).not.toContain('supersecretvalue');
  });

  it('allows explicitly reviewed public credentials', () => {
    const findings = auditPublicEnv(
      { NEXT_PUBLIC_MAPBOX_TOKEN: 'scoped-public-token' },
      { allowlist: ['NEXT_PUBLIC_MAPBOX_TOKEN'] }
    );

    expect(findings).toEqual([]);
  });
});

describe('@digitalcanopy/security secret scanning', () => {
  const fixtureSecret = (prefix: string, filler: string) => `${prefix}${filler}`;

  it('detects high-confidence key material without exposing values', () => {
    const openAiKey = fixtureSecret('sk-proj-', 'abcdefghijklmnopqrstuvwxyz');
    const awsKey = fixtureSecret('AKIA', 'ABCDEFGHIJKLMNOP');
    const githubToken = fixtureSecret('ghp_', 'abcdefghijklmnopqrstuvwxyz');
    const supabaseSecret = fixtureSecret('sb_secret_', 'abcdefghijklmnopqrstuv_12345678');
    const text = [
      `const openai = "${openAiKey}";`,
      `const aws = "${awsKey}";`,
      `const gh = "${githubToken}";`,
      `const sb = "${supabaseSecret}";`,
    ].join('\n');

    const findings = scanTextForExposedSecrets(text, { source: 'bundle.js' });
    expect(findings.map((finding) => finding.kind)).toEqual([
      'openai-api-key',
      'aws-access-key-id',
      'github-token',
      'supabase-secret-key',
    ]);
    expect(JSON.stringify(findings)).not.toContain(openAiKey);
    expect(JSON.stringify(findings)).not.toContain(awsKey);
  });

  it('detects Supabase service_role JWTs but ignores anon JWTs', () => {
    const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const makeJwt = (payload: object) => `eyJhbGciOiJIUzI1NiJ9.${encode(payload)}.abcdefgh`;
    const text = `${makeJwt({ role: 'service_role' })} ${makeJwt({ role: 'anon' })}`;

    const findings = scanTextForExposedSecrets(text);
    expect(findings).toHaveLength(1);
    expect(findings[0].kind).toBe('supabase-service-role-jwt');
  });

  it('scans nested output files while skipping node_modules', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canopy-security-scan-'));
    try {
      fs.mkdirSync(path.join(tmpDir, 'static'), { recursive: true });
      fs.mkdirSync(path.join(tmpDir, 'node_modules', 'bad'), { recursive: true });
      const openAiKey = fixtureSecret('sk-', 'abcdefghijklmnopqrstuvwxyz');
      fs.writeFileSync(path.join(tmpDir, 'static', 'bundle.js'), `const key="${openAiKey}";`);
      fs.writeFileSync(path.join(tmpDir, 'static', 'ignored.txt'), openAiKey);
      fs.writeFileSync(path.join(tmpDir, 'node_modules', 'bad', 'index.js'), openAiKey);

      const result = scanPathsForExposedSecrets([tmpDir], { cwd: tmpDir });
      expect(result.filesScanned).toBe(1);
      expect(result.findings).toHaveLength(1);
      expect(result.findings[0]).toMatchObject({ kind: 'openai-api-key', source: 'static/bundle.js' });
      expect(result.oversizedFiles).toEqual([]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('reports eligible oversized artifacts as incomplete scan coverage', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canopy-security-scan-oversized-'));
    try {
      const oversizedPath = path.join(tmpDir, 'bundle.js');
      fs.writeFileSync(oversizedPath, `console.log("${'x'.repeat(128)}");\n`);

      const result = scanPathsForExposedSecrets([tmpDir], {
        cwd: tmpDir,
        maxFileBytes: 16,
      });

      expect(result.filesScanned).toBe(0);
      expect(result.findings).toEqual([]);
      expect(result.oversizedFiles).toEqual([
        {
          path: 'bundle.js',
          sizeBytes: fs.statSync(oversizedPath).size,
          maxFileBytes: 16,
        },
      ]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
