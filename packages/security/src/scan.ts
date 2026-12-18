import fs from 'node:fs';
import path from 'node:path';
import { scanTextForExposedSecrets, SecretScanFinding } from './secrets';

export interface ScanPathsOptions {
  cwd?: string;
  extensions?: readonly string[];
  maxFileBytes?: number;
  includeNodeModules?: boolean;
  maxFindingsPerKind?: number;
}

export interface OversizedFileSkip {
  path: string;
  sizeBytes: number;
  maxFileBytes: number;
}

export interface ScanCoverageIssue {
  kind: 'zero-files-scanned';
  message: string;
}

export interface ScanPathsResult {
  filesScanned: number;
  filesSkipped: number;
  findings: SecretScanFinding[];
  oversizedFiles: OversizedFileSkip[];
  coverageIssues: ScanCoverageIssue[];
  errors: Array<{ path: string; message: string }>;
}

const DEFAULT_EXTENSIONS = ['.js', '.mjs', '.cjs', '.html', '.htm', '.json', '.map'] as const;
const DEFAULT_MAX_FILE_BYTES = 15 * 1024 * 1024;
const SKIPPED_DIRECTORIES = new Set(['.git', '.turbo', 'coverage']);
const ZERO_FILES_SCANNED_MESSAGE = 'No files were scanned; verify artifact paths, extensions, size limits, and read permissions.';

function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

function shouldSkipDirectory(name: string, fullPath: string, includeNodeModules: boolean): boolean {
  if (SKIPPED_DIRECTORIES.has(name)) return true;
  if (!includeNodeModules && name === 'node_modules') return true;
  const normalized = normalizePath(fullPath);
  return normalized.includes('/.next/cache/') || normalized.endsWith('/.next/cache');
}

function displayPath(filePath: string, cwd?: string): string {
  if (!cwd) return filePath;
  const relative = path.relative(cwd, filePath);
  return relative && !relative.startsWith('..') ? normalizePath(relative) : filePath;
}

export function collectFilesForSecretScan(
  inputPaths: readonly string[],
  options: ScanPathsOptions = {}
): {
  files: string[];
  skipped: number;
  oversizedFiles: OversizedFileSkip[];
  errors: Array<{ path: string; message: string }>;
} {
  const extensions = new Set((options.extensions || DEFAULT_EXTENSIONS).map((ext) => ext.toLowerCase()));
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const files = new Set<string>();
  const visitedDirectories = new Set<string>();
  const oversizedFiles: OversizedFileSkip[] = [];
  const errors: Array<{ path: string; message: string }> = [];
  let skipped = 0;

  const visit = (target: string) => {
    let stat: fs.Stats;
    let realPath: string;
    try {
      stat = fs.statSync(target);
      realPath = fs.realpathSync(target);
    } catch (error) {
      errors.push({ path: target, message: error instanceof Error ? error.message : String(error) });
      return;
    }

    if (stat.isDirectory()) {
      if (visitedDirectories.has(realPath)) {
        skipped++;
        return;
      }
      visitedDirectories.add(realPath);

      const name = path.basename(target);
      if (shouldSkipDirectory(name, target, options.includeNodeModules ?? false)) {
        skipped++;
        return;
      }
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(target, { withFileTypes: true });
      } catch (error) {
        errors.push({ path: target, message: error instanceof Error ? error.message : String(error) });
        return;
      }
      for (const entry of entries) {
        visit(path.join(target, entry.name));
      }
      return;
    }

    if (!stat.isFile()) {
      skipped++;
      return;
    }
    if (!extensions.has(path.extname(realPath).toLowerCase())) {
      skipped++;
      return;
    }
    if (stat.size > maxFileBytes) {
      oversizedFiles.push({ path: realPath, sizeBytes: stat.size, maxFileBytes });
      skipped++;
      return;
    }

    files.add(realPath);
  };

  const scanBasePath = options.cwd ?? process.cwd();
  for (const inputPath of inputPaths) {
    visit(path.resolve(scanBasePath, inputPath));
  }

  return { files: Array.from(files).sort(), skipped, oversizedFiles, errors };
}

export function scanPathsForExposedSecrets(
  inputPaths: readonly string[],
  options: ScanPathsOptions = {}
): ScanPathsResult {
  const collected = collectFilesForSecretScan(inputPaths, options);
  const findings: SecretScanFinding[] = [];
  const errors = [...collected.errors];
  let filesScanned = 0;
  let filesSkipped = collected.skipped;

  for (const filePath of collected.files) {
    const source = displayPath(filePath, options.cwd);
    try {
      const text = fs.readFileSync(filePath, 'utf8');
      filesScanned++;
      findings.push(
        ...scanTextForExposedSecrets(text, {
          source,
          maxFindingsPerKind: options.maxFindingsPerKind,
        })
      );
    } catch (error) {
      filesSkipped++;
      errors.push({ path: source, message: error instanceof Error ? error.message : String(error) });
    }
  }

  const coverageIssues: ScanCoverageIssue[] = filesScanned === 0
    ? [{ kind: 'zero-files-scanned', message: ZERO_FILES_SCANNED_MESSAGE }]
    : [];

  return {
    filesScanned,
    filesSkipped,
    findings: findings.sort((a, b) => String(a.source).localeCompare(String(b.source)) || a.index - b.index),
    oversizedFiles: collected.oversizedFiles.map((file) => ({
      ...file,
      path: displayPath(file.path, options.cwd),
    })),
    coverageIssues,
    errors,
  };
}
