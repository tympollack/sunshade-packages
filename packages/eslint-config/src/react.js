// React variant: base config plus react-hooks rules.
// Staged strictness: the classic rules are errors everywhere; the
// compiler-era diagnostics (refs/purity/set-state-in-effect and friends)
// run at warn while hooks are migrated, then promote to error.
import reactHooks from 'eslint-plugin-react-hooks';
import { base } from './index.js';

const CLASSIC_ERROR_RULES = new Set([
  'react-hooks/rules-of-hooks',
  'react-hooks/exhaustive-deps',
]);

const stagedRules = Object.fromEntries(
  Object.entries(reactHooks.configs.flat.recommended.rules).map(([name, level]) => [
    name,
    CLASSIC_ERROR_RULES.has(name) ? 'error' : level === 'off' ? 'off' : 'warn',
  ])
);

export const react = [
  ...base,
  {
    files: ['**/*.{ts,tsx,js,jsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: stagedRules,
  },
];

export default react;
