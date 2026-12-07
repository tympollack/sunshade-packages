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

function findLockedVersion(
  pkgName: string,
  lockPackages: Record<string, Record<string, unknown>> | null,
  lockDeps: Record<string, Record<string, unknown>> | null
): string | null {
  if (lockPackages) {
    const direct = lockPackages[`node_modules/${pkgName}`]?.version;
    if (typeof direct === 'string' && direct.trim()) {
      return direct.trim();
    }

    const suffix = `/node_modules/${pkgName}`;
    for (const [entryPath, entryMeta] of Object.entries(lockPackages)) {
      if (entryPath.endsWith(suffix) && typeof entryMeta?.version === 'string' && entryMeta.version.trim()) {
        return entryMeta.version.trim();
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
  lockJson?: Record<string, unknown> | null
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
      const resolvedVersion = findLockedVersion(pkgName, lockPackages, lockDeps);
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

function resolveInstalledCanopyVersions(
  startDir: string,
  declaredDeps: PackageDependencyVersionMap,
  existingResolved: PackageDependencyVersionMap = {}
): PackageDependencyVersionMap {
  const resolved: PackageDependencyVersionMap = { ...existingResolved };
  for (const pkgName of Object.keys(declaredDeps)) {
    if (resolved[pkgName]) continue;
    const pkgJsonPath = findAncestorFile(startDir, path.join('node_modules', pkgName, 'package.json'));
    if (!pkgJsonPath) continue;
    const installedPkg = safeReadJsonFile(pkgJsonPath);
    if (typeof installedPkg?.version === 'string' && installedPkg.version.trim()) {
      resolved[pkgName] = installedPkg.version.trim();
    }
  }
  return resolved;
}

/**
 * Reads and caches the local package.json / package-lock.json @digitalcanopy/* dependency map.
 * Walks ancestor directories for workspace lockfiles and installed node_modules versions.
 */
export function getLocalDigitalCanopyDependencies(rootDir?: string): HealthDependenciesTelemetry {
  const cwd = typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '.';
  const targetDir = rootDir ?? cwd;
  const isDefaultCwd = rootDir === undefined || targetDir === cwd;

  if (cachedLocalDependencies && isDefaultCwd) {
    return cachedLocalDependencies;
  }

  const pkgJson = safeReadJsonFile(path.join(targetDir, 'package.json'));
  const lockPath = findAncestorFile(targetDir, 'package-lock.json');
  const lockJson = lockPath ? safeReadJsonFile(lockPath) : null;
  const baseTelemetry = extractDigitalCanopyDependencies(pkgJson, lockJson);

  const mergedResolved = resolveInstalledCanopyVersions(
    targetDir,
    baseTelemetry.digitalCanopy,
    baseTelemetry.resolvedDigitalCanopy
  );

  const telemetry: HealthDependenciesTelemetry =
    Object.keys(mergedResolved).length > 0
      ? { digitalCanopy: baseTelemetry.digitalCanopy, resolvedDigitalCanopy: mergedResolved }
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
