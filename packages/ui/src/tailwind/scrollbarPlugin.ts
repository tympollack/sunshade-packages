export type CssRuleValue = string | Record<string, string | Record<string, string>>;
export type CssRuleMap = Record<string, CssRuleValue>;

export interface TailwindPluginApi {
  addUtilities: (utilities: Record<string, CssRuleMap>) => void;
  addComponents?: (components: Record<string, CssRuleMap>) => void;
  addBase?: (base: Record<string, CssRuleMap>) => void;
  matchUtilities?: (
    utilities: Record<string, (value: string) => Record<string, string>>,
    options?: {
      values?: Record<string, string>;
      type?: string | string[];
    }
  ) => void;
  theme?: (path: string, defaultValue?: unknown) => unknown;
}

export interface TailwindPluginObject {
  handler: (api: TailwindPluginApi) => void;
}

/**
 * Recursively flattens a nested Tailwind color palette object into
 * dash-separated utility keys (e.g. `{ slate: { DEFAULT: '#...', 800: '#...' } }`
 * -> `{ slate: '#...', 'slate-800': '#...' }`).
 */
export function flattenColorPalette(
  colors: Record<string, unknown>,
  prefix = ''
): Record<string, string> {
  const result: Record<string, string> = {};

  for (const [key, value] of Object.entries(colors)) {
    const nextKey = prefix ? (key === 'DEFAULT' ? prefix : `${prefix}-${key}`) : key;

    if (typeof value === 'string') {
      result[nextKey] = value;
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      Object.assign(result, flattenColorPalette(value as Record<string, unknown>, nextKey));
    }
  }

  return result;
}

export const SCOPED_SCROLLBAR_UTILITIES: Record<string, CssRuleMap> = {
  '.scrollbar-thin': {
    '&::-webkit-scrollbar': {
      width: 'var(--dc-scrollbar-size, 6px)',
      height: 'var(--dc-scrollbar-size, 6px)',
    },
    '&::-webkit-scrollbar-track': {
      background: 'var(--dc-scrollbar-track, transparent)',
    },
    '&::-webkit-scrollbar-thumb': {
      'background-color': 'var(--dc-scrollbar-thumb, rgba(113, 113, 122, 0.4))',
      'border-radius': 'var(--dc-scrollbar-radius, 9999px)',
    },
    '&::-webkit-scrollbar-thumb:hover': {
      'background-color': 'var(--dc-scrollbar-thumb-hover, rgba(113, 113, 122, 0.65))',
    },
    '&::-webkit-scrollbar-corner': {
      background: 'transparent',
    },
    '@supports not selector(::-webkit-scrollbar)': {
      'scrollbar-width': 'thin',
      'scrollbar-color':
        'var(--dc-scrollbar-thumb, rgba(113, 113, 122, 0.4)) var(--dc-scrollbar-track, transparent)',
    },
  },
  '.scrollbar-none': {
    'scrollbar-width': 'none',
    '-ms-overflow-style': 'none',
    '&::-webkit-scrollbar': {
      display: 'none',
    },
  },
};

export const SCOPED_SCROLLBAR_RESET: Record<string, CssRuleMap> = {
  ':where(.scrollbar-thin *)': {
    'scrollbar-color': 'auto',
    '--dc-scrollbar-thumb': 'initial',
    '--dc-scrollbar-thumb-hover': 'initial',
    '--dc-scrollbar-track': 'initial',
    '--dc-scrollbar-size': 'initial',
    '--dc-scrollbar-radius': 'initial',
  },
};

/**
 * Dependency-free Tailwind CSS plugin (compatible with Tailwind v3 and v4 @config)
 * providing strictly scoped `.scrollbar-thin` and `.scrollbar-none` utilities plus
 * `scrollbar-thumb-*`, `scrollbar-thumb-hover-*`, and `scrollbar-track-*` color helpers.
 *
 * Keeps top-level `addUtilities` keys to single class names (required by Tailwind v4),
 * isolates the descendant reset into `addBase` (zero specificity `:where()`), and nests
 * `@supports not selector(::-webkit-scrollbar)` inside `.scrollbar-thin` so WebKit
 * thumb hover states, sizing, and radius remain active in Chromium.
 */
export const scrollbarPlugin: TailwindPluginObject = {
  handler({ addUtilities, addBase, addComponents, matchUtilities, theme }) {
    addUtilities(SCOPED_SCROLLBAR_UTILITIES);

    if (typeof addBase === 'function') {
      addBase(SCOPED_SCROLLBAR_RESET);
    } else if (typeof addComponents === 'function') {
      addComponents(SCOPED_SCROLLBAR_RESET);
    }

    if (typeof matchUtilities === 'function') {
      const rawColors = typeof theme === 'function' ? theme('colors', {}) : {};
      const values =
        rawColors && typeof rawColors === 'object'
          ? flattenColorPalette(rawColors as Record<string, unknown>)
          : {};

      matchUtilities(
        {
          'scrollbar-thumb': (value: string) => ({
            '--dc-scrollbar-thumb': value,
          }),
          'scrollbar-thumb-hover': (value: string) => ({
            '--dc-scrollbar-thumb-hover': value,
          }),
          'scrollbar-track': (value: string) => ({
            '--dc-scrollbar-track': value,
          }),
        },
        { values, type: 'color' }
      );
    }
  },
};

export default scrollbarPlugin;
