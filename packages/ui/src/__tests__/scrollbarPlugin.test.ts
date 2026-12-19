import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it, vi } from 'vitest';
import { sunshadeTailwindPreset } from '../tailwind/preset';
import {
  flattenColorPalette,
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

  it('registers scoped .scrollbar-thin and .scrollbar-none utilities plus color matchers', () => {
    const addUtilities = vi.fn();
    const matchUtilities = vi.fn();
    const theme = vi.fn().mockReturnValue({
      transparent: 'transparent',
      slate: { 800: '#1e293b', 700: '#334155' },
      stone: { 700: '#44403c' },
    });

    scrollbarPlugin.handler({ addUtilities, matchUtilities, theme });

    expect(addUtilities).toHaveBeenCalledTimes(1);
    const utilities = addUtilities.mock.calls[0][0];
    expect(Object.keys(utilities)).toEqual(['.scrollbar-thin', '.scrollbar-none']);
    expect(utilities['.scrollbar-thin']['scrollbar-width']).toBe('thin');
    expect(utilities['.scrollbar-thin']['&::-webkit-scrollbar-thumb']).toBeDefined();
    expect(utilities['.scrollbar-none']['scrollbar-width']).toBe('none');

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
    const tsMatchUtilities = vi.fn();
    const cjsAddUtilities = vi.fn();
    const cjsMatchUtilities = vi.fn();
    const theme = () => ({ stone: { 700: '#44403c' }, transparent: 'transparent' });

    sunshadeTailwindPreset.plugins[0].handler({
      addUtilities: tsAddUtilities,
      matchUtilities: tsMatchUtilities,
      theme,
    });
    cjsPreset.plugins[0].handler({
      addUtilities: cjsAddUtilities,
      matchUtilities: cjsMatchUtilities,
      theme,
    });

    expect(cjsAddUtilities.mock.calls[0][0]).toEqual(SCOPED_SCROLLBAR_UTILITIES);
    expect(cjsAddUtilities.mock.calls[0][0]).toEqual(tsAddUtilities.mock.calls[0][0]);
    expect(cjsMatchUtilities.mock.calls[0][1]).toEqual(tsMatchUtilities.mock.calls[0][1]);
  });

  it('exports standalone scrollbar.css strictly scoped with no global selectors', () => {
    const cssPath = path.resolve(__dirname, '../styles/scrollbar.css');
    const css = fs.readFileSync(cssPath, 'utf8');

    expect(css).toContain('.scrollbar-thin');
    expect(css).toContain('.scrollbar-none');
    expect(css).toContain('scrollbar-width: thin;');
    expect(css).toContain('.scrollbar-thin::-webkit-scrollbar-thumb');

    // Ensure no unscoped global scrollbar rules exist outside comments
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(stripped).not.toMatch(/(^|[\s,}])\*[\s]*\{[^}]*scrollbar-/);
    expect(stripped).not.toMatch(/(^|[\r\n])\s*::-webkit-scrollbar/);
  });
});
