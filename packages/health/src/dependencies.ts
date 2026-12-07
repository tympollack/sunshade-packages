import fs from 'node:fs';
import path from 'node:path';
import {
  HealthDependenciesTelemetry,
  PackageDependencyVersionMap,
} from './types';

const DIGITAL_CANOPY_PREFIX = '@digitalcanopy/';

let cachedLocalDependencies: HealthDependenciesTelemetry | null = null;

/**
 * Clears the process-wide cached local dependency telemetry (for unit tests).
 */
export function resetLocalDependencyCacheForTesting(): void {
  cachedLocalDependencies = null;
}

function readLockEntryVersion(
  entryKey: string,
  lockPackages: Record<string, Record<string, unknown>> | null,
  depth = 0,
  visited = new Set<string>()
): string | null {
  if (!lockPackages || depth > 4 || visited.has(entryKey)) return null;
  visited.add(entryKey);

  const entry = lockPackages[entryKey];
  if (!entry || typeof entry !== 'object') return null;

  if (typeof entry.version === 'string' && entry.version.trim()) {
    return entry.version.trim();
  }

  if (entry.link === true && typeof entry.resolved === 'string' && entry.resolved.trim()) {
    const targetKey = entry.resolved.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    return readLockEntryVersion(targetKey, lockPackages, depth + 1, visited);
  }

  return null;
}

function normalizeRelativeAppPath(appRelativePath?: string): string | undefined {
  if (appRelativePath === undefined) return undefined;
  const normalized = appRelativePath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  return normalized === '.' ? '' : normalized;
}

function buildAncestorPrefixes(appRelativePath: string): string[] {
  const prefixes: string[] = [];
  const segments = appRelativePath ? appRelativePath.split('/').filter(Boolean) : [];
  for (let i = segments.length; i >= 0; i--) {
    const prefix = segments.slice(0, i).join('/');
    prefixes.push(prefix ? `${prefix}/` : '');
  }
  return prefixes;
}

function findLockedVersion(
  pkgName: string,
  lockPackages: Record<string, Record<string, unknown>> | null,
  lockDeps: Record<string, Record<string, unknown>> | null,
  appRelativePath?: string
): string | null {
  const normalizedRel = normalizeRelativeAppPath(appRelativePath);

  if (lockPackages) {
    if (normalizedRel !== undefined) {
      for (const prefix of buildAncestorPrefixes(normalizedRel)) {
        const version = readLockEntryVersion(`${prefix}node_modules/${pkgName}`, lockPackages);
        if (version) return version;
      }
    } else {
      const direct = readLockEntryVersion(`node_modules/${pkgName}`, lockPackages);
      if (direct) return direct;

      const suffix = `/node_modules/${pkgName}`;
      for (const entryPath of Object.keys(lockPackages)) {
        if (entryPath.endsWith(suffix)) {
          const version = readLockEntryVersion(entryPath, lockPackages);
          if (version) return version;
        }
      }
    }
  }

  const legacy = lockDeps?.[pkgName]?.version;
  if (typeof legacy === 'string' && legacy.trim()) {
    return legacy.trim();
  }

  return null;
}

/**
 * Extracts all @digitalcanopy/* declared dependency ranges from package.json
 * and optionally resolves exact locked versions from package-lock.json.
 */
export function extractDigitalCanopyDependencies(
  pkgJson: Record<string, unknown> | null | undefined,
  lockJson?: Record<string, unknown> | null,
  appRelativePath?: string
): HealthDependenciesTelemetry {
  const declaredEntries: Array<[string, string]> = [];
  const seen = new Set<string>();

  if (pkgJson && typeof pkgJson === 'object') {
    const sections = ['dependencies', 'peerDependencies', 'devDependencies', 'optionalDependencies'] as const;
    for (const section of sections) {
      const deps = pkgJson[section];
      if (!deps || typeof deps !== 'object') continue;
      for (const [name, version] of Object.entries(deps as Record<string, unknown>)) {
        if (name.startsWith(DIGITAL_CANOPY_PREFIX) && typeof version === 'string' && !seen.has(name)) {
          seen.add(name);
          declaredEntries.push([name, version]);
        }
      }
    }
  }

  declaredEntries.sort(([a], [b]) => a.localeCompare(b));
  const digitalCanopy: PackageDependencyVersionMap = Object.fromEntries(declaredEntries);

  const resolvedEntries: Array<[string, string]> = [];
  if (lockJson && typeof lockJson === 'object') {
    const lockPackages =
      lockJson.packages && typeof lockJson.packages === 'object'
        ? (lockJson.packages as Record<string, Record<string, unknown>>)
        : null;
    const lockDeps =
      lockJson.dependencies && typeof lockJson.dependencies === 'object'
        ? (lockJson.dependencies as Record<string, Record<string, unknown>>)
        : null;

    for (const [pkgName] of declaredEntries) {
      const resolvedVersion = findLockedVersion(pkgName, lockPackages, lockDeps, appRelativePath);
      if (resolvedVersion) {
        resolvedEntries.push([pkgName, resolvedVersion]);
      }
    }
  }

  if (resolvedEntries.length > 0) {
    return {
      digitalCanopy,
      resolvedDigitalCanopy: Object.fromEntries(resolvedEntries),
    };
  }

  return { digitalCanopy };
}

function safeReadJsonFile(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf-8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function findAncestorFile(startDir: string, relativePath: string, maxLevels = 4): string | null {
  let currentDir = path.resolve(startDir);
  for (let level = 0; level <= maxLevels; level++) {
    const candidate = path.join(currentDir, relativePath);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) break;
    currentDir = parentDir;
  }
  return null;
}

function resolveVersionOutward(
  startDir: string,
  pkgName: string,
  lockDir: string | null,
  lockPackages: Record<string, Record<string, unknown>> | null,
  lockDeps: Record<string, Record<string, unknown>> | null,
  maxLevels = 4
): string | null {
  let currentDir = path.resolve(startDir);
  for (let level = 0; level <= maxLevels; level++) {
    const installedPkg = safeReadJsonFile(
      path.join(currentDir, 'node_modules', pkgName, 'package.json')
    );
    if (typeof installedPkg?.version === 'string' && installedPkg.version.trim()) {
      return installedPkg.version.trim();
    }

    if (lockDir && lockPackages) {
      const relFromLock = path.relative(lockDir, currentDir).replace(/\\/g, '/');
      if (!relFromLock.startsWith('..')) {
        const prefix = relFromLock === '' || relFromLock === '.' ? '' : `${relFromLock}/`;
        const locked = readLockEntryVersion(`${prefix}node_modules/${pkgName}`, lockPackages);
        if (locked) return locked;
      }
    }

    if (lockDir && currentDir === lockDir) {
      const legacy = lockDeps?.[pkgName]?.version;
      if (typeof legacy === 'string' && legacy.trim()) {
        return legacy.trim();
      }
      break;
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) break;
    currentDir = parentDir;
  }

  return null;
}

/**
 * Reads and caches the local package.json / package-lock.json @digitalcanopy/* dependency map.
 * Walks outward from targetDir to ancestor workspace lockfiles and node_modules manifests.
 */
export function getLocalDigitalCanopyDependencies(rootDir?: string): HealthDependenciesTelemetry {
  const cwd = typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '.';
  const targetDir = rootDir ?? cwd;
  const isDefaultCwd = rootDir === undefined || targetDir === cwd;

  if (cachedLocalDependencies && isDefaultCwd) {
    return cachedLocalDependencies;
  }

  const resolvedTargetDir = path.resolve(targetDir);
  const pkgJson = safeReadJsonFile(path.join(resolvedTargetDir, 'package.json'));
  const lockPath = findAncestorFile(resolvedTargetDir, 'package-lock.json');
  const lockDir = lockPath ? path.dirname(lockPath) : null;
  const lockJson = lockPath ? safeReadJsonFile(lockPath) : null;

  let appRelativePath: string | undefined;
  if (lockDir) {
    const rel = path.relative(lockDir, resolvedTargetDir).replace(/\\/g, '/');
    if (!rel.startsWith('..')) {
      appRelativePath = rel === '.' ? '' : rel;
    }
  }

  const baseTelemetry = extractDigitalCanopyDependencies(pkgJson, lockJson, appRelativePath);
  const lockPackages =
    lockJson?.packages && typeof lockJson.packages === 'object'
      ? (lockJson.packages as Record<string, Record<string, unknown>>)
      : null;
  const lockDeps =
    lockJson?.dependencies && typeof lockJson.dependencies === 'object'
      ? (lockJson.dependencies as Record<string, Record<string, unknown>>)
      : null;

  const resolvedDigitalCanopy: PackageDependencyVersionMap = {};
  for (const pkgName of Object.keys(baseTelemetry.digitalCanopy)) {
    const resolved =
      resolveVersionOutward(resolvedTargetDir, pkgName, lockDir, lockPackages, lockDeps) ??
      baseTelemetry.resolvedDigitalCanopy?.[pkgName];
    if (resolved) {
      resolvedDigitalCanopy[pkgName] = resolved;
    }
  }

  const telemetry: HealthDependenciesTelemetry =
    Object.keys(resolvedDigitalCanopy).length > 0
      ? { digitalCanopy: baseTelemetry.digitalCanopy, resolvedDigitalCanopy }
      : { digitalCanopy: baseTelemetry.digitalCanopy };

  if (isDefaultCwd) {
    cachedLocalDependencies = telemetry;
  }

  return telemetry;
}

/**
 * Reads the local package version from package.json or pubspec.yaml if present.
 */
export function readLocalPackageVersion(rootDir?: string): string | null {
  const cwd = typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '.';
  const targetDir = rootDir ?? cwd;

  const pkgJson = safeReadJsonFile(path.join(targetDir, 'package.json'));
  if (typeof pkgJson?.version === 'string' && pkgJson.version.trim()) {
    return pkgJson.version.trim();
  }

  try {
    const pubspecPath = path.join(targetDir, 'pubspec.yaml');
    if (fs.existsSync(pubspecPath)) {
      const content = fs.readFileSync(pubspecPath, 'utf-8');
      const match = content.match(/^\s*version\s*:\s*['"]?([^\s'"#]+)['"]?/m);
      if (match && match[1]) {
        return match[1].trim();
      }
    }
  } catch {
    // Ignore unreadable pubspec.yaml
  }

  return null;
}

/**
 * Reads the local package name from package.json or pubspec.yaml if present.
 */
export function readLocalPackageName(rootDir?: string): string | null {
  const cwd = typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '.';
  const targetDir = rootDir ?? cwd;

  const pkgJson = safeReadJsonFile(path.join(targetDir, 'package.json'));
  if (typeof pkgJson?.name === 'string' && pkgJson.name.trim()) {
    return pkgJson.name.trim();
  }

  try {
    const pubspecPath = path.join(targetDir, 'pubspec.yaml');
    if (fs.existsSync(pubspecPath)) {
      const content = fs.readFileSync(pubspecPath, 'utf-8');
      const match = content.match(/^\s*name\s*:\s*['"]?([^\s'"#]+)['"]?/m);
      if (match && match[1]) {
        return match[1].trim();
      }
    }
  } catch {
    // Ignore unreadable pubspec.yaml
  }

  return null;
}
