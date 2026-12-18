import { createECDH, createPrivateKey } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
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
import { main as runSecurityCli } from '../cli';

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
  const privateKeyFindings = (text: string) => scanTextForExposedSecrets(text)
    .filter((finding) => finding.kind === 'private-key-block');
  const escapedSlash = `${String.fromCharCode(92)}/`;

  const createPkcs8PemWithSlash = () => {
    const seed = Buffer.from(Array.from({ length: 32 }, (_, index) => 255 - index));
    const pkcs8Prefix = Buffer.from('302e020100300506032b657004220420', 'hex');
    const privateKey = createPrivateKey({
      key: Buffer.concat([pkcs8Prefix, seed]),
      format: 'der',
      type: 'pkcs8',
    });
    return privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  };

  const createEncryptedTraditionalPemWithSlash = () => {
    const scalar = Buffer.from(Array.from({ length: 32 }, (_, index) => index + 1));
    const ecdh = createECDH('prime256v1');
    ecdh.setPrivateKey(scalar);
    const publicKey = ecdh.getPublicKey(undefined, 'uncompressed');
    const privateKey = createPrivateKey({
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: publicKey.subarray(1, 33).toString('base64url'),
        y: publicKey.subarray(33).toString('base64url'),
        d: scalar.toString('base64url'),
      },
      format: 'jwk',
    });

    for (let attempt = 0; attempt < 40; attempt++) {
      const pem = privateKey.export({
        type: 'sec1',
        format: 'pem',
        cipher: 'aes-256-cbc',
        passphrase: 'test-passphrase',
      }) as string;
      const firstEncodedLine = pem.split('\n')[4] || '';
      const slashIndex = firstEncodedLine.indexOf('/');
      if (slashIndex >= 0 && slashIndex < 32) return pem;
    }
    throw new Error('Unable to export an encrypted traditional test key with an early slash');
  };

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

  it('requires encoded key material after private-key delimiters', () => {
    const begin = '-----BEGIN PRIVATE KEY-----';
    const end = '-----END PRIVATE KEY-----';
    const encodedBody = 'A'.repeat(64);

    const realPem = `${begin}\n${encodedBody}\n${end}`;
    const jsEscaped = `const key = "${begin}\\n${encodedBody}\\n${end}";`;
    const jsonEscaped = `{"key":"${begin}\\n${encodedBody}\\n${end}"}`;
    const sourceMap = JSON.stringify({
      version: 3,
      sources: ['bundle.ts'],
      sourcesContent: [jsEscaped],
    });
    const bareLiteral = `const pemHeader = "${begin}";`;

    expect(sourceMap).toContain('\\\\n');
    expect(privateKeyFindings(realPem)).toHaveLength(1);
    expect(privateKeyFindings(jsEscaped)).toHaveLength(1);
    expect(privateKeyFindings(jsonEscaped)).toHaveLength(1);
    expect(privateKeyFindings(sourceMap)).toHaveLength(1);
    expect(privateKeyFindings(bareLiteral)).toEqual([]);
  });

  it('detects traditional encrypted private keys in raw and escaped forms', () => {
    const encryptedPem = createEncryptedTraditionalPemWithSlash();
    const jsEscaped = `const key = ${JSON.stringify(encryptedPem)};`;
    const crlfEscaped = `const key = "${encryptedPem.replace(/\r?\n/g, '\\r\\n')}";`;
    const jsonEscaped = JSON.stringify({ key: encryptedPem });
    const slashEscapedJson = jsonEscaped.split('/').join(escapedSlash);
    const lowercaseCipherPem = encryptedPem.replace('AES-256-CBC', 'aes-256-cbc');
    const sourceMap = JSON.stringify({
      version: 3,
      sources: ['bundle.ts'],
      sourcesContent: [jsEscaped],
    });

    expect(encryptedPem).toContain('Proc-Type: 4,ENCRYPTED');
    expect(encryptedPem).toContain('DEK-Info: AES-256-CBC,');
    const encryptedSlashIndex = (encryptedPem.split('\n')[4] || '').indexOf('/');
    expect(encryptedSlashIndex).toBeGreaterThanOrEqual(0);
    expect(encryptedSlashIndex).toBeLessThan(32);
    expect(JSON.parse(slashEscapedJson).key).toBe(encryptedPem);
    expect(() => createPrivateKey({ key: lowercaseCipherPem, passphrase: 'test-passphrase' })).not.toThrow();
    expect(privateKeyFindings(encryptedPem)).toHaveLength(1);
    expect(privateKeyFindings(lowercaseCipherPem)).toHaveLength(1);
    expect(privateKeyFindings(jsEscaped)).toHaveLength(1);
    expect(privateKeyFindings(crlfEscaped)).toHaveLength(1);
    expect(privateKeyFindings(jsonEscaped)).toHaveLength(1);
    expect(privateKeyFindings(slashEscapedJson)).toHaveLength(1);
    expect(privateKeyFindings(sourceMap)).toHaveLength(1);
  });

  it('detects valid PEM keys with escaped slashes and internal horizontal whitespace', () => {
    const pem = createPkcs8PemWithSlash();
    const jsonEscaped = JSON.stringify({ key: pem });
    const slashEscapedJson = jsonEscaped.split('/').join(escapedSlash);
    const lines = pem.split('\n');
    lines[1] = `${lines[1].slice(0, 40)}\t${lines[1].slice(40)}`;
    const whitespacePem = lines.join('\n');
    const tabEscapedJson = JSON.stringify({ key: whitespacePem });
    const endIndex = lines.findIndex((line) => line.startsWith('-----END'));
    const encodedBody = lines.slice(1, endIndex).join('');
    const narrowlyWrappedPem = [
      lines[0],
      ...(encodedBody.match(/.{1,16}/g) || []),
      lines[endIndex],
      '',
    ].join('\n');
    const headerWhitespacePem = pem.replace('-----BEGIN PRIVATE KEY-----', '-----BEGIN PRIVATE KEY----- \t');
    const unicodeNewline = `${String.fromCharCode(92)}u000a`;
    const unicodeSlash = `${String.fromCharCode(92)}u002f`;
    const unicodeEscaped = `{"key":"${pem.replace(/\n/g, unicodeNewline).split('/').join(unicodeSlash)}"}`;

    const plainSlashIndex = (pem.split('\n')[1] || '').indexOf('/');
    expect(plainSlashIndex).toBeGreaterThanOrEqual(0);
    expect(plainSlashIndex).toBeLessThan(32);
    expect(JSON.parse(unicodeEscaped).key).toBe(pem);
    expect(JSON.parse(slashEscapedJson).key).toBe(pem);
    expect(() => createPrivateKey(whitespacePem)).not.toThrow();
    expect(() => createPrivateKey(narrowlyWrappedPem)).not.toThrow();
    expect(() => createPrivateKey(headerWhitespacePem)).not.toThrow();
    expect(privateKeyFindings(jsonEscaped)).toHaveLength(1);
    expect(privateKeyFindings(slashEscapedJson)).toHaveLength(1);
    expect(privateKeyFindings(unicodeEscaped)).toHaveLength(1);
    expect(privateKeyFindings(tabEscapedJson)).toHaveLength(1);
    expect(privateKeyFindings(whitespacePem)).toHaveLength(1);
    expect(privateKeyFindings(narrowlyWrappedPem)).toHaveLength(1);
    expect(privateKeyFindings(headerWhitespacePem)).toHaveLength(1);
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
      expect(result.coverageIssues).toEqual([]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('resolves relative scan paths against the provided working directory', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canopy-security-scan-cwd-'));
    try {
      fs.mkdirSync(path.join(tmpDir, 'static'), { recursive: true });
      fs.writeFileSync(path.join(tmpDir, 'static', 'bundle.js'), 'console.log("clean");\n');

      const result = scanPathsForExposedSecrets(['static'], { cwd: tmpDir });

      expect(result.errors).toEqual([]);
      expect(result.filesScanned).toBe(1);
      expect(result.coverageIssues).toEqual([]);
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
      expect(result.coverageIssues).toEqual([
        expect.objectContaining({ kind: 'zero-files-scanned' }),
      ]);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('CLI fails scans that inspect zero eligible artifacts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canopy-security-scan-empty-'));
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      fs.writeFileSync(path.join(tmpDir, 'logo.png'), 'not-a-javascript-bundle');

      const exitCode = await runSecurityCli(['scan', tmpDir, '--json']);

      expect(exitCode).toBe(1);
      expect(logSpy).toHaveBeenCalledTimes(1);
      const payload = JSON.parse(String(logSpy.mock.calls[0][0]));
      expect(payload).toMatchObject({
        ok: false,
        filesScanned: 0,
      });
      expect(payload.coverageIssues).toEqual([
        expect.objectContaining({ kind: 'zero-files-scanned' }),
      ]);
    } finally {
      logSpy.mockRestore();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
