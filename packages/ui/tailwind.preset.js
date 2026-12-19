/**
 * Shared Tailwind CSS Configuration Preset for @sunshade/ui
 * CommonJS export for tailwind.config.js consumers.
 */
function flattenColorPalette(colors, prefix = '') {
  const result = {};

  for (const [key, value] of Object.entries(colors || {})) {
    const nextKey = prefix ? (key === 'DEFAULT' ? prefix : `${prefix}-${key}`) : key;

    if (typeof value === 'string') {
      result[nextKey] = value;
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      Object.assign(result, flattenColorPalette(value, nextKey));
    }
  }

  return result;
}

const scopedScrollbarUtilities = {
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

const scopedScrollbarReset = {
  ':where(.scrollbar-thin *)': {
    'scrollbar-color': 'auto',
    '--dc-scrollbar-thumb': 'initial',
    '--dc-scrollbar-thumb-hover': 'initial',
    '--dc-scrollbar-track': 'initial',
    '--dc-scrollbar-size': 'initial',
    '--dc-scrollbar-radius': 'initial',
  },
};

const scrollbarPlugin = {
  handler({ addUtilities, addBase, addComponents, matchUtilities, theme }) {
    addUtilities(scopedScrollbarUtilities);

    if (typeof addBase === 'function') {
      addBase(scopedScrollbarReset);
    } else if (typeof addComponents === 'function') {
      addComponents(scopedScrollbarReset);
    }

    if (typeof matchUtilities === 'function') {
      const rawColors = typeof theme === 'function' ? theme('colors', {}) : {};
      const values = rawColors && typeof rawColors === 'object' ? flattenColorPalette(rawColors) : {};

      matchUtilities(
        {
          'scrollbar-thumb': (value) => ({
            '--dc-scrollbar-thumb': value,
          }),
          'scrollbar-thumb-hover': (value) => ({
            '--dc-scrollbar-thumb-hover': value,
          }),
          'scrollbar-track': (value) => ({
            '--dc-scrollbar-track': value,
          }),
        },
        { values, type: 'color' }
      );
    }
  },
};

module.exports = {
  darkMode: ['class', '[data-theme=\"dark\"]'],
  theme: {
    extend: {
      colors: {
        sunshade: {
          DEFAULT: '#CC5500',
          orange: '#CC5500',
          burntOrange: '#CC5500',
          charcoal: '#1A1A1A',
          offwhite: '#F9F9F9',
          50: '#fff7ed',
          100: '#ffedd5',
          200: '#fed7aa',
          300: '#fdba74',
          400: '#fb923c',
          500: '#f97316',
          600: '#ea580c',
          700: '#CC5500',
          800: '#9a3412',
          900: '#7c2d12',
          950: '#431407',
        },
        cozy: {
          amber: '#F59E0B',
          gold: '#D97706',
          bark: '#291E16',
          cream: '#FAF7F2',
          warm: '#F4ECDF',
          timber: '#14100E',
        },
      },
      fontFamily: {
        sans: ['Inter', '-apple-system', 'BlinkMacSystemFont', 'SF Pro Display', 'SF Pro Text', 'Segoe UI', 'Roboto', 'sans-serif'],
        mono: ['Roboto Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'monospace'],
        telemetry: ['Roboto Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'monospace'],
        ledger: ['Roboto Mono', 'ui-monospace', 'SFMono-Regular', 'Menlo', 'Monaco', 'Consolas', 'monospace'],
      },
      boxShadow: {
        glass: '0 8px 32px 0 rgba(0, 0, 0, 0.37)',
        glow: '0 0 20px rgba(204, 85, 0, 0.35)',
        'glow-cozy': '0 0 20px rgba(245, 158, 11, 0.30)',
      },
      backdropBlur: {
        xs: '2px',
      },
      borderRadius: {
        '2xl': '1rem',
        '3xl': '1.5rem',
      },
    },
  },
  plugins: [scrollbarPlugin],
};
