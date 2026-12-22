// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { parseCliArgs, parseViewports, runAudit, formatAuditReport } from '../audit';

const execFileAsync = promisify(execFile);

const CLEAN_PAGE = (title: string, bodyInner: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title}</title>
    <style>
      body { margin: 0; background: #1A1A1A; color: #F9F9F9; font-family: sans-serif; }
      header { display: flex; align-items: center; padding: 8px 16px; }
      .nav-btn { min-width: 40px; min-height: 40px; background: #9A3412; color: #FFFFFF; border: none; font-weight: 600; }
      main { padding: 16px; }
      p { max-width: 640px; color: #D6D3D1; }
    </style>
  </head>
  <body>
    <header>
      <button type="button" class="nav-btn" aria-label="Open navigation menu" data-testid="mobile-nav-btn">Menu</button>
    </header>
    <main>${bodyInner}</main>
  </body>
</html>`;

describe('sunshade-ui-audit CLI & Headless Engine', () => {
  let server: http.Server;
  let otherOriginServer: http.Server;
  let baseUrl = '';
  let otherOriginUrl = '';
  let tmpDir = '';
  let validStorageStatePath = '';
  let invalidJsonStatePath = '';
  let seenPublicHeaders: string[] = [];
  let seenThirdPartyHeaders: string[] = [];
  let seenThirdPartyPaths: string[] = [];
  let guest200Hits = 0;

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunshade-ui-audit-test-'));

    otherOriginServer = http.createServer((req, res) => {
      if (req.url) {
        seenThirdPartyPaths.push(req.url);
      }
      if (typeof req.headers['x-audit-token'] === 'string') {
        seenThirdPartyHeaders.push(req.headers['x-audit-token']);
      }
      if (req.url === '/pixel.svg') {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
        res.end('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#fff"/></svg>');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(CLEAN_PAGE('External SSO', '<h1>External SSO</h1>'));
    });
    await new Promise<void>((resolve) => {
      otherOriginServer.listen(0, '127.0.0.1', () => {
        const addr = otherOriginServer.address();
        if (addr && typeof addr === 'object') {
          otherOriginUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    server = http.createServer((req, res) => {
      const cookieHeader = req.headers.cookie || '';
      const hasSession = cookieHeader.includes('audit_session=valid');
      const authHeader = req.headers['x-audit-token'];

      if (req.url === '/clean') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Clean Page</title>
    <style>
      body { margin: 0; background: #1A1A1A; color: #F9F9F9; font-family: sans-serif; }
      header { display: flex; align-items: center; padding: 8px 16px; }
      .nav-btn { min-width: 40px; min-height: 40px; background: #9A3412; color: #FFFFFF; border: none; font-weight: 600; }
      main { padding: 16px; }
      p { max-width: 640px; color: #D6D3D1; }
    </style>
  </head>
  <body>
    <header>
      <button type="button" class="nav-btn" aria-label="Open navigation menu" data-testid="mobile-nav-btn">Menu</button>
    </header>
    <main>
      <h1>Dashboard</h1>
      <p>Clean, high-contrast prose paragraph well below 760px width threshold.</p>
      <div style="overflow: hidden; height: 24px;" role="status" aria-busy="true">
        <span class="sr-only" data-testid="sr-only-v3" style="position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0;">Loading...</span>
        <span class="sr-only" data-testid="sr-only-v4" style="position: absolute; width: 1px; height: 1px; padding: 0; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0;">Loading more content for screen readers...</span>
      </div>
      <img src="/deferred-offscreen.png" loading="lazy" alt="Deferred asset" width="60" height="60" style="display: block; margin-top: 2400px;" />
    </main>
    <aside aria-label="Inspector" style="display: none;">Hidden desktop inspector</aside>
  </body>
</html>`);
        return;
      }

      if (req.url === '/login') {
        if (typeof authHeader === 'string') {
          seenPublicHeaders.push(authHeader);
        }
        // Real apps often redirect authenticated users away from /login
        if (hasSession) {
          res.writeHead(302, { Location: '/groups' });
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(CLEAN_PAGE('Sign In', '<h1 data-testid="login-heading">Sign In</h1><p>Please sign in.</p>'));
        return;
      }

      if (req.url === '/groups') {
        if (!hasSession) {
          res.writeHead(302, { Location: '/login' });
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          CLEAN_PAGE('Groups', '<section data-testid="groups-shell"><h1>My Groups</h1><p>Authenticated groups view.</p></section>')
        );
        return;
      }

      if (req.url === '/header-protected') {
        if (authHeader !== 'secret-audit-value') {
          res.writeHead(302, { Location: '/login' });
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          CLEAN_PAGE(
            'Header Auth',
            `<div data-testid="header-shell"><h1>Header Protected</h1><img src="${otherOriginUrl}/pixel.svg" alt="Third-party pixel" width="10" height="10" /></div>`
          )
        );
        return;
      }

      if (req.url === '/guest-200') {
        guest200Hits++;
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(CLEAN_PAGE('Guest View', '<h1>Guest Dashboard</h1><p>Accessible guest view returning 200.</p>'));
        return;
      }

      if (req.url === '/account?tab=orders') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(CLEAN_PAGE('Orders', '<div id="orders"><h1>Orders</h1></div>'));
        return;
      }

      if (req.url === '/account?tab=profile') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(CLEAN_PAGE('Profile', '<div id="profile"><h1>Profile</h1></div>'));
        return;
      }

      if (req.url === '/client-redirect') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          CLEAN_PAGE(
            'Client Redirect',
            '<h1>Redirecting</h1><script>setTimeout(() => window.location.replace("/login"), 25);</script>'
          )
        );
        return;
      }

      if (req.url === '/client-redirect-404') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          CLEAN_PAGE(
            'Client Redirect 404',
            '<h1>Redirecting</h1><script>setTimeout(() => window.location.replace("/missing-dest"), 25);</script>'
          )
        );
        return;
      }

      if (req.url === '/missing-dest') {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(CLEAN_PAGE('Not Found', '<h1>Page Not Found</h1><p>Accessible 404 page.</p>'));
        return;
      }

      if (req.url === '/late-redirect') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          CLEAN_PAGE(
            'Late Redirect',
            '<h1>Workspace</h1><script>setTimeout(() => window.history.replaceState(null, "", "/login"), 300);</script>'
          )
        );
        return;
      }

      if (req.url === '/hydration-swap') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(
          CLEAN_PAGE(
            'Hydration Swap',
            '<div data-testid="groups-shell"><h1>Groups</h1></div><script>setTimeout(() => { const el = document.querySelector("[data-testid=groups-shell]"); if (el) el.remove(); const p = document.createElement("p"); p.textContent = "Guest fallback"; document.querySelector("main").appendChild(p); }, 50);</script>'
          )
        );
        return;
      }

      if (req.url === '/hash-app') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(CLEAN_PAGE('Hash App', '<div data-testid="hash-shell"><h1>Hash App</h1></div>'));
        return;
      }

      if (req.url === '/header-redirect-off-origin') {
        res.writeHead(302, { Location: `${otherOriginUrl}/capture` });
        res.end();
        return;
      }

      if (req.url === '/cross-origin-redirect') {
        res.writeHead(302, { Location: `${otherOriginUrl}/login` });
        res.end();
        return;
      }

      if (req.url === '/defective') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Defective Page</title>
    <style>
      body { margin: 0; background: #FFFFFF; color: #111111; font-family: sans-serif; }
      .low-contrast { color: #E5E5E5; background: #FFFFFF; }
      .tiny-btn { width: 20px; height: 20px; padding: 0; font-size: 10px; }
      .overflow-box { width: 900px; height: 20px; background: #ddd; }
      .clipped-scroll { height: 40px; overflow-y: hidden; }
      .wide-prose { width: 820px; }
      .nowrap-badge { display: inline-block; width: 40px; }
      .desktop-nav { display: none; }
    </style>
  </head>
  <body>
    <aside class="desktop-nav">Hidden Sidebar</aside>
    <main>
      <h1>Defective</h1>
      <button type="button" aria-haspopup="listbox" role="combobox" aria-expanded="false" style="min-width:40px;min-height:40px;">Select</button>
      <p class="low-contrast" data-testid="bad-contrast">Hard to read low contrast text</p>
      <button type="button" class="tiny-btn" data-testid="tiny-target">x</button>
      <span class="nowrap-badge whitespace-nowrap" style="white-space: normal" data-testid="wrapped-badge">Long Wrapping Badge Label</span>
      <div style="width: 100px; overflow: hidden;"><button type="button" style="width: 160px; min-height: 40px;" data-testid="ancestor-clipped-btn">Clipped Button</button></div>
      <div class="overflow-box" data-testid="wide-box">Overflowing content</div>
      <div class="clipped-scroll" data-testid="clipped-box">
        <div style="height: 180px;">Clipped tall inner content</div>
      </div>
      <div class="clipped-scroll sr-only" data-testid="fake-sr-only-clipped" style="position: relative; width: 200px; height: 40px; overflow-y: hidden;">
        <div style="height: 180px;">Visibly clipped despite sr-only class</div>
      </div>
      <div style="position: relative; height: 24px;">
        <span data-testid="collapsed-abs-clipped" style="position: absolute; width: 1px; height: 1px; overflow: hidden;">Collapsed without clip marker</span>
      </div>
      <p class="wide-prose" data-testid="wide-prose">
        Lorem ipsum dolor sit amet, consectetur adipiscing elit. Sed do eiusmod tempor incididunt ut labore et dolore magna aliqua ut enim ad minim veniam.
      </p>
      <img src="/does-not-exist.png" alt="Broken test asset" width="60" height="60" data-testid="broken-img" />
    </main>
  </body>
</html>`);
        return;
      }

      res.writeHead(404);
      res.end('Not Found');
    });

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });

    validStorageStatePath = path.join(tmpDir, 'valid-storage-state.json');
    fs.writeFileSync(
      validStorageStatePath,
      JSON.stringify({
        cookies: [
          {
            name: 'audit_session',
            value: 'valid',
            domain: '127.0.0.1',
            path: '/',
            expires: Math.floor(Date.now() / 1000) + 3600,
            httpOnly: false,
            secure: false,
            sameSite: 'Lax',
          },
        ],
        origins: [],
      }),
      'utf8'
    );

    invalidJsonStatePath = path.join(tmpDir, 'invalid-storage-state.json');
    fs.writeFileSync(invalidJsonStatePath, '{not-valid-json', 'utf8');
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    await new Promise<void>((resolve, reject) => {
      otherOriginServer.close((err) => (err ? reject(err) : resolve()));
    });
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('parses CLI flags and environment variables cleanly', () => {
    const parsed = parseCliArgs(
      ['--url', 'http://localhost:4100/', '--routes', '/,/login,settings', '--viewports', 'mobile:375x667,desktop:1440x900', '--json'],
      {}
    );

    expect(parsed.url).toBe('http://localhost:4100');
    expect(parsed.routes).toEqual(['/', '/login', '/settings']);
    expect(parsed.viewports).toEqual([
      { name: 'mobile', width: 375, height: 667 },
      { name: 'desktop', width: 1440, height: 900 },
    ]);
    expect(parsed.json).toBe(true);

    expect(() => parseViewports('bad-viewport')).toThrow();
    expect(() => parseViewports('')).toThrow();
    expect(() => parseCliArgs(['--viewports='], {})).toThrow();
    expect(() => parseCliArgs(['--routes='], {})).toThrow();

    const authParsed = parseCliArgs(
      [
        '--url',
        'http://localhost:3000',
        '--routes',
        '/login,/groups',
        '--auth-routes',
        'groups',
        '--public-routes',
        '/login',
        '--storage-state',
        '.auth/user.json',
        '--assert-no-redirect',
        '--expect-selector',
        '/groups=[data-testid="groups-shell"]',
        '--header',
        'X-Audit-Token: secret-value',
      ],
      {}
    );
    expect(authParsed.storageState).toBe('.auth/user.json');
    expect(authParsed.authRoutes).toEqual(['/groups']);
    expect(authParsed.publicRoutes).toEqual(['/login']);
    expect(authParsed.assertNoRedirect).toBe(true);
    expect(authParsed.waitForSelectors).toEqual({ '/groups': '[data-testid="groups-shell"]' });
    expect(authParsed.extraHTTPHeaders).toEqual({ 'X-Audit-Token': 'secret-value' });

    const envParsed = parseCliArgs([], {
      SUNSHADE_AUDIT_ROUTES: '/login,/groups',
      SUNSHADE_AUDIT_STORAGE_STATE: '.auth/env.json',
      SUNSHADE_AUDIT_AUTH_ROUTES: '/groups',
      SUNSHADE_AUDIT_PUBLIC_ROUTES: '/login',
      SUNSHADE_AUDIT_ASSERT_NO_REDIRECT: 'true',
      SUNSHADE_AUDIT_EXPECT_SELECTORS: '/groups=[data-testid="groups-shell"];/login=[data-testid="login-heading"]',
    });
    expect(envParsed.storageState).toBe('.auth/env.json');
    expect(envParsed.authRoutes).toEqual(['/groups']);
    expect(envParsed.publicRoutes).toEqual(['/login']);
    expect(envParsed.assertNoRedirect).toBe(true);
    expect(envParsed.waitForSelectors).toEqual({
      '/groups': '[data-testid="groups-shell"]',
      '/login': '[data-testid="login-heading"]',
    });

    expect(() => parseCliArgs(['--expect-selector', '/groups'], {})).toThrow();
    expect(() => parseCliArgs(['--routes', '/groups', '--expect-selector', '/unknown=#x'], {})).toThrow();
    expect(() => parseCliArgs(['--header', 'MalformedHeader'], {})).toThrow();

    const queryParsed = parseCliArgs(
      [
        '--routes',
        '/search?q=tea,/other',
        '--expect-selector',
        '/search?q=tea=[data-testid="search-results"]',
      ],
      {}
    );
    expect(queryParsed.waitForSelectors).toEqual({
      '/search?q=tea': '[data-testid="search-results"]',
    });
  });

  it('rejects empty viewport/route lists in runAudit and sanitizes control chars in report output', async () => {
    await expect(
      runAudit({ url: baseUrl, routes: ['/clean'], viewports: [] })
    ).rejects.toThrow();
    await expect(
      runAudit({ url: baseUrl, routes: [], viewports: parseViewports('desktop:1280x800') })
    ).rejects.toThrow();

    const sanitized = formatAuditReport({
      baseUrl: 'http://localhost:3000\x1b[31m',
      routes: ['/'],
      viewports: [{ name: 'mobile', width: 375, height: 667 }],
      passed: false,
      totalViolations: 1,
      durationMs: 10,
      results: [
        {
          route: '/\nFAKE_PASS',
          url: 'http://localhost:3000/',
          viewport: { name: 'mobile', width: 375, height: 667 },
          passed: false,
          durationMs: 10,
          violations: [
            {
              category: 'clipped-control',
              severity: 'error',
              selector: 'btn\x1b[2J\n  PASS',
              message: 'msg\x07bell',
            },
          ],
        },
      ],
    });
    expect(sanitized).not.toContain('\x1b');
    expect(sanitized).not.toContain('\x07');
    expect(sanitized).not.toContain('\nFAKE_PASS');
  });

  it('audits compliant and defective routes across mobile and desktop viewports in one pass', async () => {
    const report = await runAudit({
      url: baseUrl,
      routes: ['/clean', '/defective'],
      viewports: parseViewports('mobile:375x667,desktop:1280x800'),
    });

    const cleanResults = report.results.filter((r) => r.route === '/clean');
    expect(cleanResults).toHaveLength(2);
    expect(cleanResults.every((r) => r.passed)).toBe(true);

    const defectiveResults = report.results.filter((r) => r.route === '/defective');
    expect(defectiveResults).toHaveLength(2);
    expect(report.passed).toBe(false);
    expect(report.totalViolations).toBeGreaterThan(0);

    const allViolations = defectiveResults.flatMap((r) => r.violations);
    const categories = new Set(allViolations.map((v) => v.category));

    expect(categories.has('axe-contrast-a11y')).toBe(true);
    expect(categories.has('horizontal-overflow')).toBe(true);
    expect(categories.has('clipped-control')).toBe(true);
    expect(categories.has('small-tap-target')).toBe(true);
    expect(categories.has('missing-mobile-nav')).toBe(true);
    expect(categories.has('unexpected-text-wrap')).toBe(true);
    expect(categories.has('clipped-scroll-container')).toBe(true);
    expect(categories.has('overwide-prose')).toBe(true);
    expect(categories.has('broken-image')).toBe(true);

    const formatted = formatAuditReport(report);
    expect(formatted).toContain('PASS  /clean');
    expect(formatted).toContain('FAIL  /defective');
    expect(formatted).toContain('[data-testid="tiny-target"]');
    expect(formatted).toContain('[data-testid="wrapped-badge"]');
    expect(formatted).toContain('[data-testid="ancestor-clipped-btn"]');
    expect(formatted).toContain('[data-testid="clipped-box"]');
    expect(formatted).toContain('[data-testid="fake-sr-only-clipped"]');
    expect(formatted).toContain('[data-testid="collapsed-abs-clipped"]');
    expect(formatted).not.toContain('[data-testid="sr-only-v3"]');
    expect(formatted).not.toContain('[data-testid="sr-only-v4"]');
    expect(formatted).toContain('[data-testid="broken-img"]');
  }, 60000);

  it('executes compiled dist/audit/cli.js bin returning exit code 0 on pass and 1 on fail', async () => {
    const cliPath = path.resolve(__dirname, '../../dist/audit/cli.js');

    const passRes = await execFileAsync(process.execPath, [
      cliPath,
      '--url',
      baseUrl,
      '--routes',
      '/clean',
      '--viewports',
      'desktop:1280x800',
      '--json',
    ]);
    const passJson = JSON.parse(passRes.stdout);
    expect(passJson.passed).toBe(true);

    let failCode = 0;
    try {
      await execFileAsync(process.execPath, [
        cliPath,
        '--url',
        baseUrl,
        '--routes',
        '/defective',
        '--viewports',
        'mobile:375x667',
      ]);
    } catch (err: any) {
      failCode = err.code ?? 1;
    }
    expect(failCode).toBe(1);
  }, 60000);

  it('validates storageState files before launching browser', async () => {
    await expect(
      runAudit({
        url: baseUrl,
        routes: ['/groups'],
        viewports: parseViewports('desktop:1280x800'),
        storageState: path.join(tmpDir, 'does-not-exist.json'),
      })
    ).rejects.toThrow(/storageState file not found/i);

    await expect(
      runAudit({
        url: baseUrl,
        routes: ['/groups'],
        viewports: parseViewports('desktop:1280x800'),
        storageState: invalidJsonStatePath,
      })
    ).rejects.toThrow(/Invalid audit storageState file/i);
  });

  it('fails redirected protected routes and validates authenticated sessions with isolated contexts', async () => {
    // 1. Explicitly authenticated route with NO credentials fails without visiting the guest 200 view
    guest200Hits = 0;
    const unauthReport = await runAudit({
      url: baseUrl,
      routes: [
        { path: '/groups', auth: true, waitForSelector: '[data-testid="groups-shell"]' },
        { path: '/guest-200', auth: true },
      ],
      viewports: parseViewports('mobile:375x667'),
    });
    expect(unauthReport.passed).toBe(false);
    expect(unauthReport.results[0].error).toMatch(/requires storageState or extraHTTPHeaders/i);
    expect(unauthReport.results[1].error).toMatch(/requires storageState or extraHTTPHeaders/i);
    expect(guest200Hits).toBe(0);

    // 1b. Non-auth route with assertNoRedirect still detects server-side 302 to /login
    const redirectReport = await runAudit({
      url: baseUrl,
      routes: [{ path: '/groups', assertNoRedirect: true }],
      viewports: parseViewports('mobile:375x667'),
    });
    expect(redirectReport.passed).toBe(false);
    expect(redirectReport.results[0].error).toMatch(/Route identity check failed for \/groups/i);
    expect(redirectReport.results[0].finalUrl).toContain('/login');

    // 2. Mixed public + authenticated routes in one pass use isolated contexts
    seenPublicHeaders = [];
    seenThirdPartyHeaders = [];
    seenThirdPartyPaths = [];
    const mixedReport = await runAudit({
      url: baseUrl,
      routes: [
        { path: '/login', auth: false, waitForSelector: '[data-testid="login-heading"]' },
        { path: '/groups', auth: true, waitForSelector: '[data-testid="groups-shell"]' },
        { path: '/header-protected', auth: true, waitForSelector: '[data-testid="header-shell"]' },
      ],
      viewports: parseViewports('mobile:375x667'),
      storageState: validStorageStatePath,
      extraHTTPHeaders: { 'X-Audit-Token': 'secret-audit-value' },
      assertNoRedirect: true,
    });
    expect(mixedReport.passed).toBe(true);
    expect(mixedReport.results[0].authenticated).toBe(false);
    expect(mixedReport.results[1].authenticated).toBe(true);
    expect(mixedReport.results[2].authenticated).toBe(true);
    // Ensure auth headers were NEVER leaked to the unauthenticated /login context OR third-party origins
    expect(seenPublicHeaders).toHaveLength(0);
    expect(seenThirdPartyPaths).toContain('/pixel.svg');
    expect(seenThirdPartyHeaders).toHaveLength(0);

    const formatted = formatAuditReport(mixedReport);
    expect(formatted).toContain('/groups [auth]');
    expect(formatted).not.toContain('secret-audit-value');
  }, 60000);

  it('catches client-side redirects, cross-origin redirects, and missing landmark selectors', async () => {
    const report = await runAudit({
      url: baseUrl,
      routes: [
        { path: '/client-redirect', assertNoRedirect: true },
        { path: '/cross-origin-redirect', assertNoRedirect: true },
        { path: '/clean', waitForSelector: '[data-testid="missing-landmark"]' },
      ],
      viewports: parseViewports('desktop:1280x800'),
      timeoutMs: 1200,
    });

    expect(report.passed).toBe(false);
    expect(report.results[0].error).toMatch(/Route identity check failed for \/client-redirect/i);
    expect(report.results[1].error).toMatch(/Route identity check failed for \/cross-origin-redirect/i);
    expect(report.results[1].finalUrl).toBe(`${otherOriginUrl}/login`);
    expect(report.results[2].error).toMatch(/landmark selector/i);

    // Expected client-side redirect waits for destination and passes when reached
    const expectedRedirectReport = await runAudit({
      url: baseUrl,
      routes: [
        {
          path: '/client-redirect',
          expectedPath: '/login',
          waitForSelector: '[data-testid="login-heading"]',
        },
      ],
      viewports: parseViewports('desktop:1280x800'),
      timeoutMs: 2000,
    });
    expect(expectedRedirectReport.passed).toBe(true);
    expect(expectedRedirectReport.results[0].finalUrl).toContain('/login');

    // Absolute URL variants differing only by query keep distinct landmark selectors
    const ordersUrl = `${baseUrl}/account?tab=orders`;
    const profileUrl = `${baseUrl}/account?tab=profile`;
    const queryVariantsReport = await runAudit({
      url: baseUrl,
      routes: [ordersUrl, profileUrl],
      waitForSelectors: {
        [ordersUrl]: '#orders',
        [profileUrl]: '#profile',
      },
      viewports: parseViewports('desktop:1280x800'),
      timeoutMs: 2000,
    });
    expect(queryVariantsReport.passed).toBe(true);
  }, 60000);

  it('guards against error-page redirects, late redirects, stale landmarks, hash route collisions, and redirect credential leaks', async () => {
    // 1. Client-side redirect to expectedPath returning HTTP 404 must fail
    const redirect404Report = await runAudit({
      url: baseUrl,
      routes: [{ path: '/client-redirect-404', expectedPath: '/missing-dest' }],
      viewports: parseViewports('desktop:1280x800'),
      timeoutMs: 2500,
    });
    expect(redirect404Report.passed).toBe(false);
    expect(redirect404Report.results[0].error).toMatch(/HTTP 404/i);

    // 2. Late History API redirect occurring during audit must fail route identity
    const lateRedirectReport = await runAudit({
      url: baseUrl,
      routes: [{ path: '/late-redirect', assertNoRedirect: true }],
      viewports: parseViewports('desktop:1280x800'),
      timeoutMs: 2500,
    });
    expect(lateRedirectReport.passed).toBe(false);
    expect(lateRedirectReport.results[0].error).toMatch(/Route identity check failed for \/late-redirect/i);
    expect(lateRedirectReport.results[0].finalUrl).toContain('/login');

    // 3. Landmark removed during hydration at the same URL must fail
    const staleLandmarkReport = await runAudit({
      url: baseUrl,
      routes: [{ path: '/hydration-swap', waitForSelector: '[data-testid="groups-shell"]' }],
      viewports: parseViewports('desktop:1280x800'),
      timeoutMs: 2500,
    });
    expect(staleLandmarkReport.passed).toBe(false);
    expect(staleLandmarkReport.results[0].error).toMatch(/landmark selector/i);

    // 4. Absolute hash routes differing only by fragment keep distinct auth settings
    const hashLoginUrl = `${baseUrl}/hash-app#/login`;
    const hashGroupsUrl = `${baseUrl}/hash-app#/groups`;
    const hashReport = await runAudit({
      url: baseUrl,
      routes: [hashLoginUrl, hashGroupsUrl],
      publicRoutes: [hashLoginUrl],
      authRoutes: [hashGroupsUrl],
      storageState: validStorageStatePath,
      viewports: parseViewports('desktop:1280x800'),
      timeoutMs: 2500,
    });
    expect(hashReport.passed).toBe(true);
    expect(hashReport.results[0].authenticated).toBe(false);
    expect(hashReport.results[1].authenticated).toBe(true);

    // 5. Cross-origin 302 redirect on authenticated route must never receive extraHTTPHeaders
    seenThirdPartyHeaders = [];
    seenThirdPartyPaths = [];
    const credRedirectReport = await runAudit({
      url: baseUrl,
      routes: [{ path: '/header-redirect-off-origin', auth: true }],
      extraHTTPHeaders: { 'X-Audit-Token': 'secret-audit-value' },
      viewports: parseViewports('desktop:1280x800'),
      timeoutMs: 2500,
    });
    expect(credRedirectReport.passed).toBe(false);
    expect(seenThirdPartyPaths).toContain('/capture');
    expect(seenThirdPartyHeaders).toHaveLength(0);
  }, 60000);

  it('runs compiled CLI with --storage-state, --auth-routes, --public-routes, and --expect-selector', async () => {
    const cliPath = path.resolve(__dirname, '../../dist/audit/cli.js');

    const passRes = await execFileAsync(process.execPath, [
      cliPath,
      '--url',
      baseUrl,
      '--routes',
      '/login,/groups',
      '--public-routes',
      '/login',
      '--auth-routes',
      '/groups',
      '--storage-state',
      validStorageStatePath,
      '--expect-selector',
      '/groups=[data-testid="groups-shell"]',
      '--viewports',
      'desktop:1280x800',
      '--json',
    ]);
    const passJson = JSON.parse(passRes.stdout);
    expect(passJson.passed).toBe(true);
    expect(passJson.results).toHaveLength(2);

    let failCode = 0;
    let failStdout = '';
    try {
      await execFileAsync(process.execPath, [
        cliPath,
        '--url',
        baseUrl,
        '--routes',
        '/groups',
        '--assert-no-redirect',
        '--viewports',
        'desktop:1280x800',
        '--json',
      ]);
    } catch (err: any) {
      failCode = err.code ?? 1;
      failStdout = err.stdout ?? '';
    }
    expect(failCode).toBe(1);
    const failJson = JSON.parse(failStdout);
    expect(failJson.passed).toBe(false);
    expect(failJson.results[0].error).toMatch(/Route identity check failed/i);
  }, 60000);
});
