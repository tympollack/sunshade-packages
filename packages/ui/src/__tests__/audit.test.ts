// @vitest-environment node
import http from 'node:http';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { parseCliArgs, parseViewports, runAudit, formatAuditReport } from '../audit';

const execFileAsync = promisify(execFile);

describe('sunshade-ui-audit CLI & Headless Engine', () => {
  let server: http.Server;
  let baseUrl = '';

  beforeAll(async () => {
    server = http.createServer((req, res) => {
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

      if (req.url === '/scrollable-board') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Scrollable Board</title>
    <style>
      body { margin: 0; background: #0f172a; color: #f8fafc; font-family: sans-serif; }
      .workspace-canvas { width: 100%; height: 400px; overflow: hidden; display: flex; flex-direction: column; }
      .vertical-scroller { flex: 1; min-height: 0; overflow-y: auto; }
      .board-scroller { display: flex; gap: 12px; width: 100%; overflow-x: auto; overflow-y: hidden; box-sizing: border-box; padding: 8px; }
      .column { flex: 0 0 280px; background: #1e293b; padding: 12px; box-sizing: border-box; }
      .btn { min-width: 40px; min-height: 40px; background: #047857; color: #ffffff; border: none; padding: 8px 12px; }
      .below-fold { margin-top: 600px; padding: 12px; }
    </style>
  </head>
  <body>
    <main class="workspace-canvas" data-testid="workspace-canvas">
      <h1 style="margin: 8px; font-size: 16px;">Board</h1>
      <div class="vertical-scroller">
        <div class="board-scroller" data-testid="board-scroll-canvas">
          <section class="column"><button type="button" class="btn" data-testid="col-1-btn">Col 1</button></section>
          <section class="column"><button type="button" class="btn" data-testid="col-2-btn">Col 2</button></section>
          <section class="column"><button type="button" class="btn" data-testid="col-3-btn">Col 3</button></section>
          <section class="column"><button type="button" class="btn" data-testid="col-4-btn">Col 4</button></section>
          <section class="column"><button type="button" class="btn" data-testid="col-5-btn">Col 5</button></section>
        </div>
        <div class="below-fold">
          <button type="button" class="btn" data-testid="below-fold-btn">Below Fold</button>
        </div>
      </div>
    </main>
  </body>
</html>`);
        return;
      }

      if (req.url === '/clipped-scroller') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Clipped Scroller</title>
    <style>
      body { margin: 0; background: #0f172a; color: #f8fafc; font-family: sans-serif; }
      .workspace-canvas { width: 800px; overflow: hidden; }
      .oversized-scroller { display: flex; gap: 12px; width: 1000px; overflow-x: auto; }
      .column { flex: 0 0 600px; }
      .btn { min-width: 40px; min-height: 40px; background: #047857; color: #ffffff; border: none; padding: 8px 12px; }
    </style>
  </head>
  <body>
    <main class="workspace-canvas" data-testid="workspace-canvas">
      <h1 style="margin: 8px; font-size: 16px;">Clipped</h1>
      <div class="oversized-scroller" data-testid="oversized-scroller">
        <section class="column"><button type="button" class="btn" data-testid="scroller-cut-off-btn">Cut Off</button></section>
        <section class="column"><button type="button" class="btn" data-testid="scroller-cut-off-btn-2">Also Cut Off</button></section>
      </div>
    </main>
  </body>
</html>`);
        return;
      }

      if (req.url === '/scroller-edge-cases-pass') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>RTL, Reverse, and Scaled Scrollers</title>
    <style>
      body { margin: 0; background: #0f172a; color: #f8fafc; font-family: sans-serif; }
      .rtl-scroller { direction: rtl; display: flex; gap: 12px; width: 300px; overflow-x: auto; padding: 8px; box-sizing: border-box; }
      .col-rev-scroller { display: flex; flex-direction: column-reverse; height: 120px; width: 300px; overflow-y: auto; gap: 12px; padding: 8px; box-sizing: border-box; }
      .scaled-scroller { width: 300px; height: 80px; overflow-x: auto; transform: scale(2); transform-origin: top left; margin-top: 16px; }
      .scaled-track { width: 900px; height: 60px; position: relative; }
      .clip-wrap { width: 300px; overflow: hidden; }
      .item { flex: 0 0 280px; }
      .v-item { flex: 0 0 80px; }
      .btn { min-width: 40px; min-height: 40px; background: #047857; color: #ffffff; border: none; padding: 8px 12px; }
    </style>
  </head>
  <body>
    <main>
      <h1 style="margin: 8px; font-size: 16px;">Reverse Scrollers</h1>
      <div class="clip-wrap">
        <div class="rtl-scroller" data-testid="rtl-scroller">
          <div class="item"><button type="button" class="btn" data-testid="rtl-btn-1">Start</button></div>
          <div class="item"><button type="button" class="btn" data-testid="rtl-btn-2">Middle</button></div>
          <div class="item"><button type="button" class="btn" data-testid="rtl-btn-3">Far Left</button></div>
        </div>
      </div>
      <div class="clip-wrap" style="height: 120px;">
        <div class="col-rev-scroller" data-testid="col-rev-scroller">
          <div class="v-item"><button type="button" class="btn" data-testid="col-rev-btn-1">Bottom</button></div>
          <div class="v-item"><button type="button" class="btn" data-testid="col-rev-btn-2">Middle</button></div>
          <div class="v-item"><button type="button" class="btn" data-testid="col-rev-btn-3">Top</button></div>
        </div>
      </div>
      <div style="width: 600px; height: 200px; overflow: hidden;">
        <div class="scaled-scroller" data-testid="scaled-scroller">
          <div class="scaled-track">
            <button type="button" class="btn" style="position: absolute; left: 700px; top: 8px;" data-testid="scaled-btn">Far Scaled</button>
          </div>
        </div>
      </div>
      <div style="width: 299.6px; overflow: hidden; margin-top: 8px;">
        <div style="width: 299.6px; overflow-x: auto;" data-testid="fractional-x-scroller">
          <div style="width: 1800px; height: 48px; display: flex; justify-content: flex-end; align-items: center;">
            <button type="button" class="btn" data-testid="fractional-x-end-btn">End X</button>
          </div>
        </div>
      </div>
      <div style="width: 200px; height: 199.6px; overflow: hidden; margin-top: 8px;">
        <div style="height: 199.6px; overflow-y: auto;" data-testid="fractional-y-scroller">
          <div style="height: 1800px; display: flex; flex-direction: column; justify-content: flex-end; align-items: flex-start;">
            <button type="button" class="btn" data-testid="fractional-y-end-btn">End Y</button>
          </div>
        </div>
      </div>
      <div style="position: relative; width: 500px; height: 60px; margin-top: 8px;">
        <div style="position: static; width: 200px; height: 60px; overflow: hidden;">
          <span style="translate: 0px;">
            <button type="button" class="btn" style="position: absolute; left: 300px; top: 8px;" data-testid="inline-translate-escaped-btn">Visible</button>
          </span>
        </div>
      </div>
    </main>
  </body>
</html>`);
        return;
      }

      if (req.url === '/scroller-edge-cases-fail') {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Invalid Scroller Clipping</title>
    <style>
      body { margin: 0; background: #0f172a; color: #f8fafc; font-family: sans-serif; }
      .pos-clip-wrap { position: relative; width: 300px; height: 100px; overflow: clip; }
      .translate-clip-wrap { width: 300px; height: 100px; overflow: clip; translate: 0px; margin-top: 16px; }
      .static-scroller { position: static; width: 300px; height: 100px; overflow-x: auto; }
      .track { width: 900px; height: 60px; }
      .abs-btn { position: absolute; left: 500px; top: 10px; min-width: 40px; min-height: 40px; background: #047857; color: #ffffff; border: none; }
      .abs-panel { position: absolute; left: 500px; top: 10px; }
      .collapsed-wrap { width: 300px; height: 200px; overflow: hidden; display: flex; flex-direction: column; margin-top: 16px; }
      .full-header { flex: 0 0 200px; }
      .collapsed-scroller { flex: 1; min-height: 0; overflow-y: auto; }
      .btn { min-width: 40px; min-height: 40px; background: #047857; color: #ffffff; border: none; }
    </style>
  </head>
  <body>
    <main>
      <div class="pos-clip-wrap" data-testid="pos-clip-wrap">
        <div class="static-scroller">
          <div class="track">
            <button type="button" class="abs-btn" data-testid="escaped-abs-btn">Hidden Abs</button>
          </div>
        </div>
      </div>
      <div class="pos-clip-wrap" style="margin-top: 16px;" data-testid="panel-clip-wrap">
        <div class="static-scroller">
          <div class="track">
            <div class="abs-panel">
              <button type="button" class="btn" data-testid="escaped-panel-btn">Hidden In Panel</button>
            </div>
          </div>
        </div>
      </div>
      <div class="translate-clip-wrap" data-testid="translate-clip-wrap">
        <button type="button" class="abs-btn" data-testid="translated-clip-btn">Hidden Translate</button>
      </div>
      <span style="display: inline-block; width: 200px; height: 60px; overflow: hidden; translate: 0px; margin-top: 16px;" data-testid="inline-block-translate-wrap">
        <button type="button" class="btn" style="position: absolute; left: 300px; top: 8px;" data-testid="inline-block-translate-btn">Clipped IB</button>
      </span>
      <div class="collapsed-wrap" data-testid="collapsed-wrap">
        <div class="full-header"><h1 style="margin: 8px; font-size: 16px;">Full Header</h1></div>
        <div class="collapsed-scroller">
          <button type="button" class="btn" data-testid="collapsed-btn">Unreachable</button>
        </div>
      </div>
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
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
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
      ['--routes', '/search?q=tea,/other', '--expect-selector', '/search?q=tea=[data-testid="search-results"]'],
      {}
    );
    expect(queryParsed.waitForSelectors).toEqual({
      '/search?q=tea': '[data-testid="search-results"]',
    });
  });

  it('rejects empty viewport/route lists in runAudit and sanitizes control chars in report output', async () => {
    await expect(runAudit({ url: baseUrl, routes: ['/clean'], viewports: [] })).rejects.toThrow();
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

    const categories = new Set(defectiveResults.flatMap((r) => r.violations).map((v) => v.category));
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

  it('allows reachable controls inside horizontal/vertical scrollers within overflow-hidden canvases while still flagging clipped scrollers', async () => {
    const report = await runAudit({
      url: baseUrl,
      routes: ['/scrollable-board', '/clipped-scroller'],
      viewports: parseViewports('desktop:1280x800'),
    });

    const boardResult = report.results.find((r) => r.route === '/scrollable-board');
    expect(boardResult?.passed).toBe(true);
    expect(boardResult?.violations).toEqual([]);

    const clippedResult = report.results.find((r) => r.route === '/clipped-scroller');
    expect(clippedResult?.passed).toBe(false);
    expect(
      clippedResult?.violations.some(
        (v) => v.category === 'clipped-control' && v.selector.includes('scroller-cut-off-btn')
      )
    ).toBe(true);
  }, 60000);

  it('handles RTL/column-reverse scrollers while catching escaped positioned controls and collapsed scrollers', async () => {
    const report = await runAudit({
      url: baseUrl,
      routes: ['/scroller-edge-cases-pass', '/scroller-edge-cases-fail'],
      viewports: parseViewports('desktop:1280x800'),
    });

    const passResult = report.results.find((r) => r.route === '/scroller-edge-cases-pass');
    expect(passResult?.passed).toBe(true);
    expect(passResult?.violations).toEqual([]);

    const failResult = report.results.find((r) => r.route === '/scroller-edge-cases-fail');
    expect(failResult?.passed).toBe(false);
    expect(
      failResult?.violations.some(
        (v) => v.category === 'clipped-control' && v.selector.includes('escaped-abs-btn')
      )
    ).toBe(true);
    expect(
      failResult?.violations.some(
        (v) => v.category === 'clipped-control' && v.selector.includes('escaped-panel-btn')
      )
    ).toBe(true);
    expect(
      failResult?.violations.some(
        (v) => v.category === 'clipped-control' && v.selector.includes('translated-clip-btn')
      )
    ).toBe(true);
    expect(
      failResult?.violations.some(
        (v) => v.category === 'clipped-control' && v.selector.includes('inline-block-translate-btn')
      )
    ).toBe(true);
    expect(
      failResult?.violations.some(
        (v) => v.category === 'clipped-control' && v.selector.includes('collapsed-btn')
      )
    ).toBe(true);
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
    expect(JSON.parse(passRes.stdout).passed).toBe(true);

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
    } catch (err) {
      failCode = (err as { code?: number }).code ?? 1;
    }
    expect(failCode).toBe(1);
  }, 60000);
});
