#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { readChangesets } from '@changesets/read';
import { readConfig } from '@changesets/config';
import { assembleReleasePlan } from '@changesets/assemble-release-plan';
import { readPreState } from '@changesets/pre';
import { getPackages } from '@manypkg/get-packages';

const INCREMENT_RANK = new Map([
  ['none', 0],
  ['patch', 1],
  ['minor', 2],
  ['major', 3],
]);

const increment = process.argv[2] || 'patch';
const targetPkg = process.argv[3] || 'all';

if (!['patch', 'minor', 'major'].includes(increment)) {
  console.error(`Error: Invalid increment '${increment}'. Must be 'patch', 'minor', or 'major'.`);
  process.exit(1);
}

const packagesDir = path.resolve(process.cwd(), 'packages');
const workspacePackages = fs
  .readdirSync(packagesDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => path.join(packagesDir, entry.name, 'package.json'))
  .filter((pkgPath) => fs.existsSync(pkgPath))
  .map((pkgPath) => JSON.parse(fs.readFileSync(pkgPath, 'utf8')))
  .filter((pkg) => pkg.name && pkg.private !== true)
  .map((pkg) => pkg.name);

const selectedPackages =
  targetPkg === 'all'
    ? workspacePackages
    : workspacePackages.filter((name) => name === targetPkg);

if (selectedPackages.length === 0) {
  console.error(`Error: Unknown target package '${targetPkg}'. Available: ${workspacePackages.join(', ')}`);
  process.exit(1);
}

/**
 * Assembles the pending Changesets release plan directly from disk without
 * calling `changeset status` (which performs a Git diff against `baseBranch`
 * and fails on `staging` checkouts lacking local `main` or when tracked
 * package files are modified with zero pending changesets).
 */
async function loadPendingReleasePlan(cwd) {
  const packages = await getPackages(cwd);
  const configResult = await readConfig(cwd, packages);
  if (!configResult.config || (configResult.errors && configResult.errors.length > 0)) {
    const details = configResult.errors?.join('\n  - ') || 'Unknown Changesets config error';
    throw new Error(`Invalid Changesets configuration:\n  - ${details}`);
  }
  const preState = await readPreState(cwd);
  const changesets = await readChangesets(cwd);
  return assembleReleasePlan(changesets, packages, configResult.config, preState);
}

let plan;
try {
  plan = await loadPendingReleasePlan(process.cwd());
} catch (err) {
  console.error(
    `Error: Failed to assemble pending Changesets release plan: ${err instanceof Error ? err.message : String(err)}`
  );
  process.exit(1);
}

const requestedRank = INCREMENT_RANK.get(increment) ?? 0;
const pendingReleases = Array.isArray(plan?.releases)
  ? plan.releases.filter((r) => r && r.type && r.type !== 'none')
  : [];

const conflicts = [];
for (const release of pendingReleases) {
  const isSelected = selectedPackages.includes(release.name);
  const pendingRank = INCREMENT_RANK.get(release.type) ?? 0;
  const ids = Array.isArray(release.changesets) ? release.changesets.join(', ') : '';
  const summary = `${release.name}: pending '${release.type}' (${release.oldVersion} -> ${release.newVersion})${ids ? ` via [${ids}]` : ''}`;

  if (isSelected && pendingRank > requestedRank) {
    conflicts.push(summary);
  } else if (!isSelected && targetPkg !== 'all') {
    conflicts.push(`${summary} (unrelated package would also be versioned)`);
  }
}

if (conflicts.length > 0) {
  console.error(
    `Error: Pending Changesets conflict with manual '${increment}' release for '${targetPkg}':`
  );
  for (const line of conflicts) {
    console.error(`  - ${line}`);
  }
  console.error(
    'Aborting before committing or publishing. Merge/complete the pending Changesets release PR first (or choose a matching increment when no unrelated packages are pending).'
  );
  process.exit(1);
}

let content = '---\n';
for (const pkgName of selectedPackages) {
  content += `"${pkgName}": ${increment}\n`;
}
content += `---\n\nManual ${increment} release for ${targetPkg}\n`;

if (!fs.existsSync('.changeset')) {
  fs.mkdirSync('.changeset');
}
fs.writeFileSync('.changeset/manual-trigger.md', content);

console.log(`✓ Created changeset for ${increment} bump of ${targetPkg}`);
console.log('Applying version bump with changeset version...');
execSync('npx changeset version', { stdio: 'inherit' });
console.log('Rebuilding packages...');
execSync('npm run build', { stdio: 'inherit' });
console.log(`\n🎉 Successfully bumped ${targetPkg} (${increment})!`);
