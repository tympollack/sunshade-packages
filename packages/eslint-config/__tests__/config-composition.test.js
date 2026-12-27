import { describe, it, expect } from 'vitest';
import { base } from '../src/index.js';
import { react } from '../src/react.js';

describe('@digitalcanopy/eslint-config composition', () => {
  it('base config loads as a non-empty flat config array', () => {
    expect(Array.isArray(base)).toBe(true);
    expect(base.length).toBeGreaterThan(0);
  });

  it('react variant extends the base config', () => {
    expect(react.length).toBeGreaterThan(base.length);
  });

  it('react variant covers both .ts and .tsx files — hooks live in plain .ts files', () => {
    const hooksBlock = react.find((c) => c.plugins && c.plugins['react-hooks']);
    expect(hooksBlock).toBeDefined();
    expect(hooksBlock.files).toContain('**/*.{ts,tsx,js,jsx}');
  });

  it('staged strictness contract: classic hook rules are errors', () => {
    const hooksBlock = react.find((c) => c.plugins && c.plugins['react-hooks']);
    expect(hooksBlock.rules['react-hooks/rules-of-hooks']).toBe('error');
    expect(hooksBlock.rules['react-hooks/exhaustive-deps']).toBe('error');
  });

  it('staged strictness contract: compiler-era diagnostics stay at warn until promotion', () => {
    const hooksBlock = react.find((c) => c.plugins && c.plugins['react-hooks']);
    const compilerEra = Object.entries(hooksBlock.rules).filter(
      ([name]) =>
        name.startsWith('react-hooks/') &&
        !['react-hooks/rules-of-hooks', 'react-hooks/exhaustive-deps'].includes(name)
    );
    expect(compilerEra.length).toBeGreaterThan(0);
    for (const [name, level] of compilerEra) {
      expect([ 'warn', 'off' ], `${name} should be warn or off in the staged era`).toContain(level);
    }
  });

  it('leading-underscore bindings are the documented intentionally-unused convention', () => {
    // Flat config semantics: later blocks override earlier ones, so the LAST
    // block defining the rule is the effective one.
    const rulesBlocks = base.filter((c) => c.rules && c.rules['@typescript-eslint/no-unused-vars']);
    expect(rulesBlocks.length).toBeGreaterThan(0);
    const rulesBlock = rulesBlocks[rulesBlocks.length - 1];
    const [, options] = rulesBlock.rules['@typescript-eslint/no-unused-vars'];
    expect(options.argsIgnorePattern).toBe('^_');
    expect(options.varsIgnorePattern).toBe('^_');
  });

  it('base config ignores build artifacts', () => {
    const ignoresBlock = base.find((c) => Array.isArray(c.ignores));
    expect(ignoresBlock.ignores).toContain('**/dist/**');
    expect(ignoresBlock.ignores).toContain('**/node_modules/**');
  });
});

describe('staged export', () => {
  it('registers both plugins in-object — the flat-config resolution trap guard', async () => {
    const { staged } = await import('../src/staged.js');
    expect(staged.plugins['react-hooks']).toBeDefined();
    expect(staged.plugins['react']).toBeDefined();
  });

  it('carries the ecosystem-standard staged rule set at warn', async () => {
    const { staged } = await import('../src/staged.js');
    for (const rule of [
      '@typescript-eslint/no-explicit-any',
      'no-empty',
      'react-hooks/exhaustive-deps',
      'no-useless-assignment',
      'react/no-unescaped-entities',
    ]) {
      expect(staged.rules[rule], rule).toBe('warn');
    }
  });

  it('preserves the underscore-convention options on no-unused-vars', async () => {
    const { staged } = await import('../src/staged.js');
    const rule = staged.rules['@typescript-eslint/no-unused-vars'];
    expect(Array.isArray(rule)).toBe(true);
    expect(rule[0]).toBe('warn');
    expect(rule[1].argsIgnorePattern).toBe('^_');
  });
});
