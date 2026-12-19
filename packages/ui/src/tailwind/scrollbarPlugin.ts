export type CssRuleMap = Record<string, string | Record<string, string>>;

export interface TailwindPluginApi {
  addUtilities: (utilities: Record<string, CssRuleMap>) => void;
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
    '--dc-scrollbar-track': 'transparent',
    '--dc-scrollbar-thumb': 'rgba(113, 113, 122, 0.4)',
    '--dc-scrollbar-thumb-hover': 'rgba(113, 113, 122, 0.65)',
    '--dc-scrollbar-size': '6px',
    '--dc-scrollbar-radius': '9999px',
    'scrollbar-width': 'thin',
    'scrollbar-color': 'var(--dc-scrollbar-thumb) var(--dc-scrollbar-track)',
    '&::-webkit-scrollbar': {
      width: 'var(--dc-scrollbar-size)',
      height: 'var(--dc-scrollbar-size)',
    },
    '&::-webkit-scrollbar-track': {
      background: 'var(--dc-scrollbar-track)',
    },
    '&::-webkit-scrollbar-thumb': {
      'background-color': 'var(--dc-scrollbar-thumb)',
      'border-radius': 'var(--dc-scrollbar-radius)',
    },
    '&::-webkit-scrollbar-thumb:hover': {
      'background-color': 'var(--dc-scrollbar-thumb-hover)',
    },
    '&::-webkit-scrollbar-corner': {
      background: 'transparent',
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

/**
 * Dependency-free Tailwind CSS plugin (compatible with Tailwind v3 and v4 @config)
 * providing strictly scoped `.scrollbar-thin` and `.scrollbar-none` utilities plus
 * `scrollbar-thumb-*`, `scrollbar-thumb-hover-*`, and `scrollbar-track-*` color helpers.
 *
 * Avoids any global `::-webkit-scrollbar` or `* { scrollbar-width }` leakage.
 */
export const scrollbarPlugin: TailwindPluginObject = {
  handler({ addUtilities, matchUtilities, theme }) {
    addUtilities(SCOPED_SCROLLBAR_UTILITIES);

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
