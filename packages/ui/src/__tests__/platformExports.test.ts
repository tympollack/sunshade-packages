import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC_ROOT = path.resolve(__dirname, '..');
const PKG_ROOT = path.resolve(SRC_ROOT, '..');

const BANNED_WEB_MODULES = new Set([
  'react-native',
  'react-native-web',
  'nativewind',
  'solito',
]);

const HOOK_OR_PORTAL_PATTERN =
  /\b(useState|useEffect|useRef|useId|useCallback|useMemo|useContext|useLayoutEffect|createPortal)\b/;

function extractImportSpecifiers(source: string): string[] {
  const specs: string[] = [];
  const regex = /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(source)) !== null) {
    specs.push(match[1]);
  }
  return specs;
}

function resolveLocalModule(fromFile: string, specifier: string): string | null {
  const base = path.resolve(path.dirname(fromFile), specifier);
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.js`,
    `${base}.jsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

function collectTransitiveImports(entryFile: string): {
  visitedFiles: string[];
  externalModules: Set<string>;
} {
  const visited = new Set<string>();
  const externalModules = new Set<string>();
  const queue = [entryFile];

  while (queue.length > 0) {
    const file = queue.pop()!;
    if (visited.has(file)) continue;
    visited.add(file);

    const content = fs.readFileSync(file, 'utf8');
    for (const spec of extractImportSpecifiers(content)) {
      if (spec.startsWith('.')) {
        const resolved = resolveLocalModule(file, spec);
        if (resolved && !visited.has(resolved)) {
          queue.push(resolved);
        }
      } else {
        const rootPkg = spec.startsWith('@')
          ? spec.split('/').slice(0, 2).join('/')
          : spec.split('/')[0];
        externalModules.add(rootPkg);
      }
    }
  }

  return {
    visitedFiles: Array.from(visited),
    externalModules,
  };
}

describe('Platform Subpath Exports (@digitalcanopy/ui/web & /native)', () => {
  it('declares ./web, ./native, and ./modal-manager exports pointing to existing files', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'package.json'), 'utf8'));
    for (const subpath of ['./web', './native', './modal-manager']) {
      expect(pkg.exports[subpath]).toBeDefined();
      const target =
        typeof pkg.exports[subpath] === 'string'
          ? pkg.exports[subpath]
          : pkg.exports[subpath].default;
      expect(fs.existsSync(path.join(PKG_ROOT, target))).toBe(true);
    }
  });

  it('keeps @digitalcanopy/ui/web barrel server-safe and strictly free of RN imports', () => {
    const webEntry = path.join(SRC_ROOT, 'web.ts');
    const source = fs.readFileSync(webEntry, 'utf8');

    // Barrel must NOT carry 'use client' (which turns `cn`, `tokens`, `SiteFooter` into client references).
    expect(source.trimStart().startsWith("'use client'")).toBe(false);

    const cnSource = fs.readFileSync(path.join(SRC_ROOT, 'utils/cn.ts'), 'utf8');
    expect(cnSource.trimStart().startsWith("'use client'")).toBe(false);

    const footerSource = fs.readFileSync(path.join(SRC_ROOT, 'components/SiteFooter.tsx'), 'utf8');
    expect(footerSource.trimStart().startsWith("'use client'")).toBe(false);

    const { visitedFiles, externalModules } = collectTransitiveImports(webEntry);
    expect(visitedFiles.length).toBeGreaterThan(10);

    for (const banned of BANNED_WEB_MODULES) {
      expect(externalModules.has(banned)).toBe(false);
    }

    // Every interactive module under /web that uses hooks or createPortal must declare 'use client'.
    const missingDirective: string[] = [];
    for (const file of visitedFiles) {
      const content = fs.readFileSync(file, 'utf8');
      if (HOOK_OR_PORTAL_PATTERN.test(content) && !content.trimStart().startsWith("'use client'")) {
        missingDirective.push(path.relative(SRC_ROOT, file));
      }
    }
    expect(missingDirective).toEqual([]);
  });

  it('keeps @digitalcanopy/ui/modal-manager strictly DOM-only with zero RN or React runtime imports', () => {
    const managerEntry = path.join(SRC_ROOT, 'components/Modal/modalManager.ts');
    const { externalModules } = collectTransitiveImports(managerEntry);

    for (const banned of BANNED_WEB_MODULES) {
      expect(externalModules.has(banned)).toBe(false);
    }
    expect(externalModules.has('react')).toBe(false);
    expect(externalModules.has('react-dom')).toBe(false);
  });

  it('exports the expected native primitives from @digitalcanopy/ui/native', () => {
    const nativeEntry = path.join(SRC_ROOT, 'native.ts');
    const source = fs.readFileSync(nativeEntry, 'utf8');

    for (const expected of [
      './components/GlassCard',
      './components/AtmosphericBadge',
      './components/TokenBalanceBadge',
      './components/PrimaryButton',
      './components/CommunityPoll',
      './components/EventsCarousel',
      './components/Modal/ModalShell.native',
      './components/SelectableTile/SelectableTile.native',
    ]) {
      expect(source).toContain(expected);
    }
  });
});
