import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { sunshadeTailwindPreset } from '../tailwind/preset';
import {
  flattenColorPalette,
  SCOPED_SCROLLBAR_RESET,
  SCOPED_SCROLLBAR_UTILITIES,
  scrollbarPlugin,
} from '../tailwind/scrollbarPlugin';

const require = createRequire(import.meta.url);
const cjsPreset = require('../../tailwind.preset.js');

describe('Scoped Scrollbar Utilities (@digitalcanopy/ui)', () => {
  it('flattens nested Tailwind color palettes accurately', () => {
    const flattened = flattenColorPalette({
      transparent: 'transparent',
      slate: {
        DEFAULT: '#64748b',
        800: '#1e293b',
        950: '#020617',
      },
    });

    expect(flattened).toEqual({
      transparent: 'transparent',
      slate: '#64748b',
      'slate-800': '#1e293b',
      'slate-950': '#020617',
    });
  });

  it('registers Tailwind-v4-valid single-class utility keys, nested @supports rules, and addBase descendant reset', () => {
    const addUtilities = vi.fn();
    const addBase = vi.fn();
    const matchUtilities = vi.fn();
    const theme = vi.fn().mockReturnValue({
      transparent: 'transparent',
      slate: { 800: '#1e293b', 700: '#334155' },
      stone: { 700: '#44403c' },
    });

    scrollbarPlugin.handler({ addUtilities, addBase, matchUtilities, theme });

    expect(addUtilities).toHaveBeenCalledTimes(1);
    const utilities = addUtilities.mock.calls[0][0];

    // Tailwind v4 rejects non-class top-level keys (such as `@supports` or `:where(...)`) in addUtilities.
    expect(Object.keys(utilities)).toEqual(['.scrollbar-thin', '.scrollbar-none']);
    for (const key of Object.keys(utilities)) {
      expect(key).toMatch(/^\.[a-z][a-z0-9-]*$/);
    }

    // Never sets non-auto scrollbar-width/color on .scrollbar-thin unconditionally
    // (which disables ::-webkit-scrollbar-thumb:hover, width, and radius in Chromium).
    expect(utilities['.scrollbar-thin']['scrollbar-width']).toBeUndefined();
    expect(utilities['.scrollbar-thin']['scrollbar-color']).toBeUndefined();

    // Uses var() fallbacks instead of assigning defaults that clobber color utilities.
    expect(utilities['.scrollbar-thin']['--dc-scrollbar-thumb']).toBeUndefined();
    expect(utilities['.scrollbar-thin']['&::-webkit-scrollbar-thumb']).toBeDefined();
    expect(utilities['.scrollbar-thin']['&::-webkit-scrollbar-thumb:hover']).toBeDefined();

    // Standard properties are nested inside .scrollbar-thin under @supports (valid in both TW v3 & v4).
    const supportsRules = utilities['.scrollbar-thin']['@supports not selector(::-webkit-scrollbar)'];
    expect(supportsRules).toMatchObject({
      'scrollbar-width': 'thin',
    });
    expect(utilities['.scrollbar-none']['scrollbar-width']).toBe('none');

    // Resets inherited scrollbar-color and custom properties via addBase at zero specificity.
    expect(addBase).toHaveBeenCalledTimes(1);
    expect(addBase).toHaveBeenCalledWith(SCOPED_SCROLLBAR_RESET);
    expect(addBase.mock.calls[0][0][':where(.scrollbar-thin *)']).toMatchObject({
      'scrollbar-color': 'auto',
      '--dc-scrollbar-thumb': 'initial',
      '--dc-scrollbar-thumb-hover': 'initial',
      '--dc-scrollbar-track': 'initial',
    });

    expect(matchUtilities).toHaveBeenCalledTimes(1);
    const [matchers, options] = matchUtilities.mock.calls[0];
    expect(matchers['scrollbar-thumb']('#44403c')).toEqual({
      '--dc-scrollbar-thumb': '#44403c',
    });
    expect(matchers['scrollbar-thumb-hover']('#334155')).toEqual({
      '--dc-scrollbar-thumb-hover': '#334155',
    });
    expect(matchers['scrollbar-track']('transparent')).toEqual({
      '--dc-scrollbar-track': 'transparent',
    });
    expect(options).toEqual({
      values: {
        transparent: 'transparent',
        'slate-800': '#1e293b',
        'slate-700': '#334155',
        'stone-700': '#44403c',
      },
      type: 'color',
    });
  });

  it('keeps TS preset and CJS tailwind.preset.js in parity', () => {
    expect(Array.isArray(sunshadeTailwindPreset.plugins)).toBe(true);
    expect(Array.isArray(cjsPreset.plugins)).toBe(true);

    const tsAddUtilities = vi.fn();
    const tsAddBase = vi.fn();
    const tsMatchUtilities = vi.fn();
    const cjsAddUtilities = vi.fn();
    const cjsAddBase = vi.fn();
    const cjsMatchUtilities = vi.fn();
    const theme = () => ({ stone: { 700: '#44403c' }, transparent: 'transparent' });

    sunshadeTailwindPreset.plugins[0].handler({
      addUtilities: tsAddUtilities,
      addBase: tsAddBase,
      matchUtilities: tsMatchUtilities,
      theme,
    });
    cjsPreset.plugins[0].handler({
      addUtilities: cjsAddUtilities,
      addBase: cjsAddBase,
      matchUtilities: cjsMatchUtilities,
      theme,
    });

    expect(cjsAddUtilities.mock.calls[0][0]).toEqual(SCOPED_SCROLLBAR_UTILITIES);
    expect(cjsAddUtilities.mock.calls[0][0]).toEqual(tsAddUtilities.mock.calls[0][0]);
    expect(cjsAddBase.mock.calls[0][0]).toEqual(SCOPED_SCROLLBAR_RESET);
    expect(cjsAddBase.mock.calls[0][0]).toEqual(tsAddBase.mock.calls[0][0]);
    expect(cjsMatchUtilities.mock.calls[0][1]).toEqual(tsMatchUtilities.mock.calls[0][1]);
  });

  it('exports standalone scrollbar.css layered in @layer components, @supports-gated, and leak-free', () => {
    const cssPath = path.resolve(__dirname, '../styles/scrollbar.css');
    const css = fs.readFileSync(cssPath, 'utf8');
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');

    expect(stripped).toContain('@layer components');
    expect(stripped).toContain('@supports not selector(::-webkit-scrollbar)');
    expect(stripped).toContain(':where(.scrollbar-thin *)');
    expect(stripped).toContain('scrollbar-color: auto;');
    expect(stripped).toContain('.scrollbar-thin::-webkit-scrollbar-thumb');
    expect(stripped).toContain('.scrollbar-none');

    // Never assign default helper variables on .scrollbar-thin (use var() fallbacks instead).
    expect(stripped).not.toMatch(/\.scrollbar-thin\s*\{[^}]*(?:^|[;{\s])--dc-scrollbar-[a-z-]+\s*:/);

    // Ensure no unscoped global scrollbar rules exist outside comments
    expect(stripped).not.toMatch(/(^|[\s,}])\*[\s]*\{[^}]*scrollbar-/);
    expect(stripped).not.toMatch(/(^|[\r\n])\s*::-webkit-scrollbar/);
  });
});
