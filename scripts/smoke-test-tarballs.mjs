#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunshade-tarball-smoke-'));

function packAndExtract(pkgRelDir, scopeName, pkgShortName) {
  const pkgRoot = path.join(repoRoot, pkgRelDir);
  const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'package.json'), 'utf8'));

  const packOutput =
    process.platform === 'win32'
      ? execFileSync('cmd.exe', ['/c', 'npm', 'pack', '--pack-destination', tmpDir], {
          cwd: pkgRoot,
          encoding: 'utf8',
        })
      : execFileSync('npm', ['pack', '--pack-destination', tmpDir], {
          cwd: pkgRoot,
          encoding: 'utf8',
        });

  const tarballName = packOutput.trim().split(/\r?\n/).pop();
  assert.ok(tarballName && tarballName.endsWith('.tgz'), `Expected tarball name, got: ${packOutput}`);
  const tarballPath = path.join(tmpDir, tarballName);

  const installDir = path.join(tmpDir, 'node_modules', scopeName, pkgShortName);
  fs.mkdirSync(installDir, { recursive: true });
  const localTarballPath = path.join(installDir, tarballName);
  fs.copyFileSync(tarballPath, localTarballPath);
  execFileSync('tar', ['-xzf', tarballName, '--strip-components=1'], {
    cwd: installDir,
    stdio: 'pipe',
  });
  fs.unlinkSync(localTarballPath);

  for (const [subpath, targets] of Object.entries(pkgJson.exports)) {
    for (const [condition, relPath] of Object.entries(targets)) {
      const fullPath = path.resolve(installDir, relPath);
      assert.ok(
        fs.existsSync(fullPath),
        `[${pkgJson.name}] Missing exported ${condition} target for "${subpath}": ${relPath}`
      );
    }
  }
}

try {
  // Link peer dependencies (react, react-dom) only — intentionally omit @digitalcanopy/ui
  // so plain Node execution fails if @digitalcanopy/cadence leaks uncompiled @digitalcanopy/ui/tokens.
  const nodeModulesDir = path.join(tmpDir, 'node_modules');
  fs.mkdirSync(nodeModulesDir, { recursive: true });
  for (const peer of ['react', 'react-dom']) {
    const srcPeer = path.join(repoRoot, 'node_modules', peer);
    if (fs.existsSync(srcPeer)) {
      fs.symlinkSync(srcPeer, path.join(nodeModulesDir, peer), 'junction');
    }
  }

  packAndExtract('packages/links', '@digitalcanopy', 'links');
  packAndExtract('packages/cadence', '@digitalcanopy', 'cadence');
  packAndExtract('packages/health', '@digitalcanopy', 'health');
  packAndExtract('packages/security', '@digitalcanopy', 'security');
  packAndExtract('packages/sso', '@digitalcanopy', 'sso');

  const consumerCjs = path.join(tmpDir, 'consumer.cjs');
  fs.writeFileSync(consumerCjs, '');
  const requireFromTmp = createRequire(consumerCjs);

  // 1. Verify @digitalcanopy/links CJS shared default client across . and ./react
  const React = requireFromTmp('react');
  const { renderToStaticMarkup } = requireFromTmp('react-dom/server');
  const linksRoot = requireFromTmp('@digitalcanopy/links');
  const linksReact = requireFromTmp('@digitalcanopy/links/react');

  const defaultClientKey = Symbol.for('@digitalcanopy/links/defaultClient');
  delete globalThis[defaultClientKey];

  // Calling useTrackedLink in ./react initializes the default client if unset
  renderToStaticMarkup(
    React.createElement(() => {
      linksReact.useTrackedLink('https://sunshade.icu', { enabled: false });
      return null;
    })
  );
  const reactCreatedClient = globalThis[defaultClientKey];
  assert.equal(typeof reactCreatedClient?.shortenUrl, 'function');
  assert.strictEqual(
    linksRoot.getDefaultClient(),
    reactCreatedClient,
    'CJS @digitalcanopy/links root must return the client initialized by ./react'
  );

  const customClient = new linksRoot.LinksClient({ baseUrl: 'https://custom.links.sunshade.icu' });
  linksRoot.setDefaultClient(customClient);
  assert.strictEqual(linksRoot.getDefaultClient(), customClient);
  assert.strictEqual(
    globalThis[defaultClientKey],
    customClient,
    'CJS @digitalcanopy/links and ./react must share the same default client slot'
  );

  // 2. Verify @digitalcanopy/cadence CJS loads in plain Node and shares widgetRegistry across entries
  const cadenceRoot = requireFromTmp('@digitalcanopy/cadence');
  const cadenceCore = requireFromTmp('@digitalcanopy/cadence/core');
  const cadenceWidgets = requireFromTmp('@digitalcanopy/cadence/widgets');
  const cadenceAdapters = requireFromTmp('@digitalcanopy/cadence/adapters');

  assert.equal(typeof cadenceCore.createInitialSessionState, 'function');
  assert.equal(typeof cadenceAdapters.getCadenceAppPreset, 'function');

  cadenceRoot.registerWidget({
    id: 'tarball-smoke-widget',
    title: 'Smoke Widget',
    category: 'vocab',
    component: () => null,
  });
  assert.ok(
    cadenceWidgets.getWidgetById('tarball-smoke-widget'),
    'CJS @digitalcanopy/cadence and ./widgets must share widgetRegistry'
  );
  let adapterWidgetId = null;
  renderToStaticMarkup(
    React.createElement(() => {
      const session = cadenceAdapters.useEcosystemCadenceSession('COZY', {
        persist: false,
        rng: () => 0.99,
      });
      adapterWidgetId = session.chapterCardProps.widget?.id ?? null;
      return null;
    })
  );
  assert.equal(
    adapterWidgetId,
    'tarball-smoke-widget',
    'CJS ./adapters must read widgets registered through root @digitalcanopy/cadence'
  );
  cadenceRoot.resetWidgetRegistry(true);

  // 3. Verify ESM imports for both packages in plain Node
  const esmScript = `
    import assert from 'node:assert/strict';
    import React from 'react';
    import { renderToStaticMarkup } from 'react-dom/server';
    import * as linksRoot from '@digitalcanopy/links';
    import * as linksReact from '@digitalcanopy/links/react';
    import * as cadenceRoot from '@digitalcanopy/cadence';
    import * as cadenceCore from '@digitalcanopy/cadence/core';
    import * as cadenceWidgets from '@digitalcanopy/cadence/widgets';
    import * as cadenceAdapters from '@digitalcanopy/cadence/adapters';
    import * as healthRoot from '@digitalcanopy/health';
    import * as healthCli from '@digitalcanopy/health/cli';
    import * as securityRoot from '@digitalcanopy/security';
    import * as securityNext from '@digitalcanopy/security/next';
    import * as securityEnv from '@digitalcanopy/security/env';
    import * as securitySecrets from '@digitalcanopy/security/secrets';
    import * as securityScan from '@digitalcanopy/security/scan';
    import * as ssoRoot from '@digitalcanopy/sso';
    import * as ssoHash from '@digitalcanopy/sso/hash';
    import * as ssoOtp from '@digitalcanopy/sso/otp';
    import * as ssoCookies from '@digitalcanopy/sso/cookies';
    import * as ssoRoles from '@digitalcanopy/sso/roles';

    const defaultClientKey = Symbol.for('@digitalcanopy/links/defaultClient');
    delete globalThis[defaultClientKey];

    renderToStaticMarkup(
      React.createElement(() => {
        linksReact.useTrackedLink('https://sunshade.icu', { enabled: false });
        return null;
      })
    );
    const reactCreatedClient = globalThis[defaultClientKey];
    assert.equal(typeof reactCreatedClient?.shortenUrl, 'function');
    assert.strictEqual(
      linksRoot.getDefaultClient(),
      reactCreatedClient,
      'ESM @digitalcanopy/links root must return the client initialized by ./react'
    );

    const custom = new linksRoot.LinksClient({ baseUrl: 'https://esm.links.sunshade.icu' });
    linksRoot.setDefaultClient(custom);
    assert.strictEqual(linksRoot.getDefaultClient(), custom);
    assert.strictEqual(globalThis[defaultClientKey], custom);
    assert.equal(typeof linksReact.useTrackedLink, 'function');
    assert.equal(typeof linksReact.SafeAnchor, 'function');

    assert.equal(typeof cadenceCore.cadenceReducer, 'function');
    assert.equal(typeof cadenceAdapters.getCadenceAppPreset, 'function');
    cadenceRoot.registerWidget({
      id: 'esm-smoke-widget',
      title: 'ESM Smoke Widget',
      category: 'puzzle',
      component: () => null,
    });
    assert.ok(cadenceWidgets.getWidgetById('esm-smoke-widget'));
    cadenceRoot.resetWidgetRegistry(true);

    // Verify @digitalcanopy/health ESM imports
    assert.equal(typeof healthRoot.createHealthRouteHandler, 'function');
    assert.equal(typeof healthRoot.resolveBuildMetadata, 'function');
    assert.equal(typeof healthRoot.pingSupabase, 'function');
    assert.equal(typeof healthCli.main, 'function');

    assert.equal(typeof securityRoot.buildSecurityHeaders, 'function');
    assert.equal(typeof securityRoot.createSunshadeCspDirectives, 'function');
    assert.equal(typeof securityNext.createNextSecurityHeaders, 'function');
    assert.equal(typeof securityEnv.auditPublicEnv, 'function');
    assert.equal(typeof securitySecrets.scanTextForExposedSecrets, 'function');
    assert.equal(typeof securityScan.scanPathsForExposedSecrets, 'function');

    assert.equal(typeof ssoRoot.hashAccessCode, 'function');
    assert.equal(typeof ssoHash.verifyAccessCode, 'function');
    assert.equal(typeof ssoOtp.createOtpChallenge, 'function');
    assert.equal(typeof ssoCookies.buildSessionCookieOptions, 'function');
    assert.equal(typeof ssoRoles.assertRole, 'function');
  `;
  const consumerMjs = path.join(tmpDir, 'consumer.mjs');
  fs.writeFileSync(consumerMjs, esmScript);
  execFileSync(process.execPath, [consumerMjs], { stdio: 'pipe' });

  // 4. Verify @digitalcanopy/health CJS & CLI binary execution
  const healthRoot = requireFromTmp('@digitalcanopy/health');
  assert.equal(typeof healthRoot.createHealthRouteHandler, 'function');
  const healthCliOut = path.join(tmpDir, 'health-smoke.json');
  const healthCliBin = path.join(tmpDir, 'node_modules', '@digitalcanopy', 'health', 'dist', 'cli.js');
  execFileSync(
    process.execPath,
    [
      healthCliBin,
      '--app-id',
      'smoke-app',
      '--out',
      healthCliOut,
      '--sha',
      '1234567890abcdef',
      '--branch',
      'staging',
      '--no-git',
    ],
    { stdio: 'pipe' }
  );
  const emittedHealth = JSON.parse(fs.readFileSync(healthCliOut, 'utf8'));
  assert.equal(emittedHealth.appId, 'smoke-app');
  assert.equal(emittedHealth.build.shortSha, '1234567');

  const securityRoot = requireFromTmp('@digitalcanopy/security');
  const securityNext = requireFromTmp('@digitalcanopy/security/next');
  assert.equal(typeof securityRoot.buildSecurityHeaders, 'function');
  assert.equal(typeof securityRoot.createSunshadeCspDirectives, 'function');
  assert.equal(typeof securityNext.createNextSecurityHeaders, 'function');

  // Verify CJS @digitalcanopy/sso root and ./roles share RoleAuthorizationError identity
  const ssoRootCjs = requireFromTmp('@digitalcanopy/sso');
  const ssoRolesCjs = requireFromTmp('@digitalcanopy/sso/roles');
  let caughtRoleError = null;
  try {
    ssoRolesCjs.assertRole({ role: 'delegate' }, ['primary_executive', 'admin']);
  } catch (err) {
    caughtRoleError = err;
  }
  assert.ok(
    caughtRoleError instanceof ssoRootCjs.RoleAuthorizationError,
    'CJS @digitalcanopy/sso/roles assertRole must throw root RoleAuthorizationError'
  );

  const securityScanFixture = path.join(tmpDir, 'security-scan-fixture');
  fs.mkdirSync(securityScanFixture, { recursive: true });
  fs.writeFileSync(path.join(securityScanFixture, 'clean.js'), 'console.log("clean");\n');
  const securityCliBin = path.join(tmpDir, 'node_modules', '@digitalcanopy', 'security', 'dist', 'cli.js');
  const securityScanOutput = execFileSync(
    process.execPath,
    [securityCliBin, 'scan', securityScanFixture, '--json'],
    { encoding: 'utf8' }
  );
  const securityScanPayload = JSON.parse(securityScanOutput);
  assert.equal(securityScanPayload.ok, true);
  assert.equal(securityScanPayload.findings.length, 0);

  console.log('✓ @digitalcanopy/links, @digitalcanopy/cadence, @digitalcanopy/health, @digitalcanopy/security & @digitalcanopy/sso tarball smoke test passed (plain Node CJS + ESM + CLI)');
} finally {
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
