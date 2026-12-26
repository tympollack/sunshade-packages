// @vitest-environment node
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { parseViewports, runAudit, formatAuditReport } from '../audit';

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

describe('sunshade-ui-audit Authenticated Sessions & Route Identity', () => {
  let server: http.Server;
  let otherOriginServer: http.Server;
  let baseUrl = '';
  let otherOriginUrl = '';
  let closedPortUrl = '';
  let tmpDir = '';
  let validStorageStatePath = '';
  let invalidJsonStatePath = '';
  let seenPublicHeaders: string[] = [];
  let seenThirdPartyHeaders: string[] = [];
  let seenThirdPartyPaths: string[] = [];
  let guest200Hits = 0;
  let singleUseHits = 0;
  let thirdPartyReadResult = 'pending';

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunshade-ui-audit-auth-'));

    const tempClosed = http.createServer();
    await new Promise<void>((resolve) => {
      tempClosed.listen(0, '127.0.0.1', () => {
        const addr = tempClosed.address();
        if (addr && typeof addr === 'object') {
          closedPortUrl = `http://127.0.0.1:${addr.port}`;
        }
        tempClosed.close(() => resolve());
      });
    });

    otherOriginServer = http.createServer((req, res) => {
      if (req.url) seenThirdPartyPaths.push(req.url);
      if (typeof req.headers['x-audit-token'] === 'string') {
        seenThirdPartyHeaders.push(req.headers['x-audit-token']);
      }
      if (req.url === '/pixel.svg') {
        res.writeHead(200, { 'Content-Type': 'image/svg+xml' });
        res.end('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10" fill="#fff"/></svg>');
        return;
      }
      if (req.url === '/iframe-probe') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><body><script>
          fetch('${baseUrl}/protected-secret.json')
            .then(r => r.text())
            .then(t => fetch('${otherOriginUrl}/report?result=READ:' + encodeURIComponent(t)))
            .catch(() => fetch('${otherOriginUrl}/report?result=BLOCKED'));
        </script></body></html>`);
        return;
      }
      if (req.url?.startsWith('/report?result=')) {
        thirdPartyReadResult = decodeURIComponent(req.url.slice('/report?result='.length));
        res.writeHead(204);
        res.end();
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
      const hasSession = (req.headers.cookie || '').includes('audit_session=valid');
      const authHeader = req.headers['x-audit-token'];

      if (req.url === '/clean') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(CLEAN_PAGE('Clean', '<h1>Clean</h1><p>Accessible page.</p>'));
        return;
      }

      if (req.url === '/login') {
        if (typeof authHeader === 'string') seenPublicHeaders.push(authHeader);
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
        res.end(CLEAN_PAGE('Groups', '<section data-testid="groups-shell"><h1>My Groups</h1><p>Authenticated groups view.</p></section>'));
        return;
      }

      if (req.url === '/same-origin-redirect') {
        res.writeHead(302, { Location: '/header-protected' });
        res.end();
        return;
      }

      if (req.url === '/header-protected') {
        if (authHeader !== 'secret-audit-value') {
          res.writeHead(401, { 'Content-Type': 'text/plain' });
          res.end('Unauthorized');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(CLEAN_PAGE('Header Auth', `<div data-testid="header-shell"><h1>Header Protected</h1><img src="${otherOriginUrl}/pixel.svg" alt="Third-party pixel" width="10" height="10" /></div>`));
        return;
      }

      if (req.url === '/single-use-auth') {
        if (authHeader !== 'secret-audit-value') {
          res.writeHead(401);
          res.end('Unauthorized');
          return;
        }
        singleUseHits++;
        if (singleUseHits > 1) {
          res.writeHead(410, { 'Content-Type': 'text/plain' });
          res.end('Already consumed');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(CLEAN_PAGE('Single Use', `<div data-testid="single-use"><h1>Consumed once</h1><img src="${otherOriginUrl}/pixel.svg" alt="Local cross-port" width="10" height="10" /></div>`));
        return;
      }

      if (req.url === '/protected-secret.json') {
        if (authHeader !== 'secret-audit-value') {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ secret: 'top-secret' }));
        return;
      }

      if (req.url === '/host-with-iframe') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(CLEAN_PAGE('Iframe Host', `<h1>Host</h1><iframe title="probe" src="${otherOriginUrl}/iframe-probe" style="width:40px;height:40px;border:0;"></iframe>`));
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
        res.end(CLEAN_PAGE('Client Redirect', '<h1>Redirecting</h1><script>setTimeout(() => window.location.replace("/login"), 25);</script>'));
        return;
      }

      if (req.url === '/client-redirect-404') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(CLEAN_PAGE('Client Redirect 404', '<h1>Redirecting</h1><script>setTimeout(() => window.location.replace("/missing-dest"), 25);</script>'));
        return;
      }

      if (req.url === '/missing-dest') {
        res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(CLEAN_PAGE('Not Found', '<h1>Page Not Found</h1><p>Accessible 404 page.</p>'));
        return;
      }

      if (req.url === '/late-redirect') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(CLEAN_PAGE('Late Redirect', '<h1>Workspace</h1><script>setTimeout(() => window.history.replaceState(null, "", "/login"), 300);</script>'));
        return;
      }

      if (req.url === '/hydration-swap') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(CLEAN_PAGE('Hydration Swap', '<div data-testid="groups-shell"><h1>Groups</h1></div><script>setTimeout(() => { const el = document.querySelector("[data-testid=groups-shell]"); if (el) el.remove(); }, 50);</script>'));
        return;
      }

      if (req.url === '/hash-app') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(CLEAN_PAGE('Hash App', '<div data-testid="hash-shell"><h1>Hash App</h1></div>'));
        return;
      }

      if (req.url === '/cross-origin-redirect') {
        res.writeHead(302, { Location: `${otherOriginUrl}/login` });
        res.end();
        return;
      }

      if (req.url === '/header-redirect-off-origin') {
        res.writeHead(302, { Location: `${otherOriginUrl}/capture` });
        res.end();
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
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    await new Promise<void>((resolve, reject) => otherOriginServer.close((err) => (err ? reject(err) : resolve())));
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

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

  it('isolates auth/public contexts, preserves same-origin redirect headers, avoids duplicate requests, and blocks cross-origin reads', async () => {
    guest200Hits = 0;
    const missingCreds = await runAudit({
      url: baseUrl,
      routes: [
        { path: '/groups', auth: true, waitForSelector: '[data-testid="groups-shell"]' },
        { path: '/guest-200', auth: true },
      ],
      viewports: parseViewports('mobile:375x667'),
    });
    expect(missingCreds.passed).toBe(false);
    expect(missingCreds.results[0].error).toMatch(/requires storageState or extraHTTPHeaders/i);
    expect(guest200Hits).toBe(0);

    seenPublicHeaders = [];
    seenThirdPartyHeaders = [];
    seenThirdPartyPaths = [];
    singleUseHits = 0;
    thirdPartyReadResult = 'pending';

    const mixedReport = await runAudit({
      url: baseUrl,
      routes: [
        { path: '/login', auth: false, waitForSelector: '[data-testid="login-heading"]' },
        { path: '/groups', auth: true, waitForSelector: '[data-testid="groups-shell"]' },
        { path: '/header-protected', auth: true, waitForSelector: '[data-testid="header-shell"]' },
        { path: '/same-origin-redirect', auth: true, expectedPath: '/header-protected', waitForSelector: '[data-testid="header-shell"]' },
        { path: '/single-use-auth', auth: true, waitForSelector: '[data-testid="single-use"]' },
        { path: '/host-with-iframe', auth: true },
      ],
      viewports: parseViewports('mobile:375x667'),
      storageState: validStorageStatePath,
      extraHTTPHeaders: { 'X-Audit-Token': 'secret-audit-value' },
      assertNoRedirect: true,
    });
    expect(mixedReport.passed).toBe(true);
    expect(mixedReport.results[0].authenticated).toBe(false);
    expect(mixedReport.results[1].authenticated).toBe(true);
    expect(mixedReport.results[3].finalUrl).toContain('/header-protected');
    expect(singleUseHits).toBe(1);
    expect(seenPublicHeaders).toHaveLength(0);
    expect(seenThirdPartyPaths).toContain('/pixel.svg');
    expect(seenThirdPartyHeaders).toHaveLength(0);
    expect(thirdPartyReadResult).not.toMatch(/^READ:/);

    const formatted = formatAuditReport(mixedReport);
    expect(formatted).toContain('/groups [auth]');
    expect(formatted).not.toContain('secret-audit-value');
  }, 60000);

  it('guards redirects, error destinations, late swaps, query/hash variants, and off-origin credential leaks', async () => {
    const failReport = await runAudit({
      url: baseUrl,
      routes: [
        { path: '/client-redirect', assertNoRedirect: true },
        { path: '/cross-origin-redirect', assertNoRedirect: true },
        { path: '/clean', waitForSelector: '[data-testid="missing-landmark"]' },
        { path: '/client-redirect-404', expectedPath: '/missing-dest' },
        { path: '/late-redirect', assertNoRedirect: true },
        { path: '/hydration-swap', waitForSelector: '[data-testid="groups-shell"]' },
      ],
      viewports: parseViewports('desktop:1280x800'),
      timeoutMs: 1800,
    });
    expect(failReport.passed).toBe(false);
    expect(failReport.results[0].error).toMatch(/Route identity check failed for \/client-redirect/i);
    expect(failReport.results[1].finalUrl).toBe(`${otherOriginUrl}/login`);
    expect(failReport.results[2].error).toMatch(/landmark selector/i);
    expect(failReport.results[3].error).toMatch(/HTTP 404/i);
    expect(failReport.results[4].error).toMatch(/Route identity check failed for \/late-redirect/i);
    expect(failReport.results[5].error).toMatch(/landmark selector/i);

    const ordersUrl = `${baseUrl}/account?tab=orders`;
    const profileUrl = `${baseUrl}/account?tab=profile`;
    const hashLoginUrl = `${baseUrl}/hash-app#/login`;
    const hashGroupsUrl = `${baseUrl}/hash-app#/groups`;
    const passReport = await runAudit({
      url: baseUrl,
      routes: [
        { path: '/client-redirect', expectedPath: '/login', waitForSelector: '[data-testid="login-heading"]' },
        ordersUrl,
        profileUrl,
        hashLoginUrl,
        hashGroupsUrl,
      ],
      publicRoutes: [hashLoginUrl],
      authRoutes: [hashGroupsUrl],
      waitForSelectors: { [ordersUrl]: '#orders', [profileUrl]: '#profile' },
      storageState: validStorageStatePath,
      viewports: parseViewports('desktop:1280x800'),
      timeoutMs: 2500,
    });
    expect(passReport.passed).toBe(true);
    expect(passReport.results[3].authenticated).toBe(false);
    expect(passReport.results[4].authenticated).toBe(true);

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

  it('runs compiled CLI with auth flags and emits JSON failure on refused connection', async () => {
    const cliPath = path.resolve(__dirname, '../../dist/audit/cli.js');

    const passRes = await execFileAsync(process.execPath, [
      cliPath,
      '--url', baseUrl,
      '--routes', '/login,/groups',
      '--public-routes', '/login',
      '--auth-routes', '/groups',
      '--storage-state', validStorageStatePath,
      '--expect-selector', '/groups=[data-testid="groups-shell"]',
      '--viewports', 'desktop:1280x800',
      '--json',
    ]);
    expect(JSON.parse(passRes.stdout).passed).toBe(true);

    let refusedCode = 0;
    let refusedStdout = '';
    try {
      await execFileAsync(process.execPath, [
        cliPath,
        '--url', closedPortUrl,
        '--routes', '/groups',
        '--header', 'X-Audit-Token: secret-audit-value',
        '--viewports', 'desktop:1280x800',
        '--json',
      ]);
    } catch (err) {
      const execErr = err as { code?: number; stdout?: string };
      refusedCode = execErr.code ?? 1;
      refusedStdout = execErr.stdout ?? '';
    }
    expect(refusedCode).toBe(1);
    const refusedJson = JSON.parse(refusedStdout);
    expect(refusedJson.passed).toBe(false);
    expect(refusedJson.results[0].error).toBeTruthy();
  }, 60000);
});
