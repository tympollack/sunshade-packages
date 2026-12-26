#!/usr/bin/env node
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..');
const bumpScript = path.join(repoRoot, 'scripts', 'bump-version.mjs');

function initTempWorkspace(dirs, { pendingChangeset, modifyTrackedFile }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunshade-bump-test-'));
  dirs.push(tmpDir);

  fs.writeFileSync(path.join(tmpDir, '.gitignore'), 'node_modules\n');

  // Link repository node_modules so the script resolves hoisted @changesets/* packages
  fs.symlinkSync(
    path.join(repoRoot, 'node_modules'),
    path.join(tmpDir, 'node_modules'),
    'junction'
  );

  fs.writeFileSync(
    path.join(tmpDir, 'package.json'),
    JSON.stringify(
      {
        name: 'tmp-monorepo',
        private: true,
        workspaces: ['packages/*'],
        packageManager: 'npm@10.8.2',
      },
      null,
      2
    )
  );
  fs.writeFileSync(
    path.join(tmpDir, 'package-lock.json'),
    JSON.stringify({ name: 'tmp-monorepo', lockfileVersion: 3, requires: true, packages: {} }, null, 2)
  );
  fs.mkdirSync(path.join(tmpDir, '.changeset'), { recursive: true });
  fs.writeFileSync(
    path.join(tmpDir, '.changeset', 'config.json'),
    JSON.stringify(
      {
        $schema: 'https://unpkg.com/@changesets/config@3.1.1/schema.json',
        changelog: '@changesets/cli/changelog',
        commit: false,
        fixed: [],
        linked: [],
        access: 'public',
        baseBranch: 'main',
        updateInternalDependencies: 'patch',
        ignore: [],
      },
      null,
      2
    )
  );
  fs.mkdirSync(path.join(tmpDir, 'packages', 'sso', 'src'), { recursive: true });
  fs.writeFileSync(
    path.join(tmpDir, 'packages', 'sso', 'package.json'),
    JSON.stringify({ name: '@digitalcanopy/sso', version: '0.1.0' }, null, 2)
  );
  fs.writeFileSync(path.join(tmpDir, 'packages', 'sso', 'src', 'index.ts'), 'export const a = 1;\n');

  if (pendingChangeset) {
    fs.writeFileSync(path.join(tmpDir, '.changeset', 'sso-initial.md'), pendingChangeset);
  }

  // Create a staging-only Git repo (no local `main` branch at all).
  execFileSync('git', ['init', '-b', 'staging'], { cwd: tmpDir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: tmpDir, stdio: 'pipe' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmpDir, stdio: 'pipe' });
  execFileSync('git', ['add', '-A'], { cwd: tmpDir, stdio: 'pipe' });
  execFileSync('git', ['commit', '-m', 'init staging without main'], { cwd: tmpDir, stdio: 'pipe' });

  if (modifyTrackedFile) {
    fs.writeFileSync(
      path.join(tmpDir, 'packages', 'sso', 'src', 'index.ts'),
      'export const a = 2;\n'
    );
  }

  return tmpDir;
}

function makeFakeBinDir() {
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sunshade-fake-bin-'));
  const logPath = path.join(binDir, 'calls.log');
  if (process.platform === 'win32') {
    fs.writeFileSync(
      path.join(binDir, 'npx.cmd'),
      `@echo off\necho npx %* >> "${logPath}"\nexit /b 0\n`
    );
    fs.writeFileSync(
      path.join(binDir, 'npm.cmd'),
      `@echo off\necho npm %* >> "${logPath}"\nexit /b 0\n`
    );
  } else {
    for (const cmd of ['npx', 'npm']) {
      const p = path.join(binDir, cmd);
      fs.writeFileSync(p, `#!/usr/bin/env sh\necho "${cmd} $*" >> "${logPath}"\nexit 0\n`);
      fs.chmodSync(p, 0o755);
    }
  }
  return { binDir, logPath };
}

function runBump(cwd, args, extraPath) {
  const env = { ...process.env };
  if (extraPath) {
    env.PATH = `${extraPath}${path.delimiter}${env.PATH ?? ''}`;
  }
  try {
    const stdout = execFileSync(process.execPath, [bumpScript, ...args], {
      cwd,
      env,
      encoding: 'utf8',
      stdio: 'pipe',
    });
    return { status: 0, stdout, stderr: '' };
  } catch (err) {
    return {
      status: err.status ?? 1,
      stdout: err.stdout ? String(err.stdout) : '',
      stderr: err.stderr ? String(err.stderr) : '',
    };
  }
}

const dirs = [];
try {
  // 1. On staging without local `main`, pending minor changeset rejects manual patch bump
  const conflictDir = initTempWorkspace(dirs, {
    pendingChangeset: '---\n"@digitalcanopy/sso": minor\n---\n\nInitial release\n',
    modifyTrackedFile: false,
  });
  const conflictRes = runBump(conflictDir, ['patch', '@digitalcanopy/sso']);
  assert.equal(conflictRes.status, 1, 'Expected conflict exit code 1');
  assert.match(conflictRes.stderr, /Pending Changesets conflict/);
  assert.match(conflictRes.stderr, /@digitalcanopy\/sso: pending 'minor'/);
  assert.ok(
    !fs.existsSync(path.join(conflictDir, '.changeset', 'manual-trigger.md')),
    'Must not write manual-trigger.md when blocked by conflict'
  );

  // 2. On staging without local `main`, modified tracked package file + zero pending changesets succeeds
  const cleanDir = initTempWorkspace(dirs, {
    pendingChangeset: null,
    modifyTrackedFile: true,
  });
  const fakeBin = makeFakeBinDir();
  dirs.push(fakeBin.binDir);
  const cleanRes = runBump(cleanDir, ['patch', '@digitalcanopy/sso'], fakeBin.binDir);
  assert.equal(cleanRes.status, 0, `Expected exit 0, got stderr: ${cleanRes.stderr}`);
  const manualPath = path.join(cleanDir, '.changeset', 'manual-trigger.md');
  assert.ok(fs.existsSync(manualPath), 'Expected manual-trigger.md to be created');
  assert.match(fs.readFileSync(manualPath, 'utf8'), /"@digitalcanopy\/sso": patch/);
  assert.match(fs.readFileSync(fakeBin.logPath, 'utf8'), /npx changeset version/);

  // 3. Malformed pending changeset fails closed before writing manual-trigger.md
  const badDir = initTempWorkspace(dirs, {
    pendingChangeset: 'not valid frontmatter',
    modifyTrackedFile: false,
  });
  const badRes = runBump(badDir, ['patch', '@digitalcanopy/sso']);
  assert.equal(badRes.status, 1, 'Expected malformed changeset to fail closed');
  assert.match(badRes.stderr, /Failed to assemble pending Changesets release plan/);
  assert.ok(
    !fs.existsSync(path.join(badDir, '.changeset', 'manual-trigger.md')),
    'Must not write manual-trigger.md on parse error'
  );

  console.log('✓ bump-version regression tests passed (staging-only, unversioned edits, malformed changeset)');
} finally {
  for (const dir of dirs) {
    const nm = path.join(dir, 'node_modules');
    if (fs.existsSync(nm)) {
      fs.unlinkSync(nm);
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
