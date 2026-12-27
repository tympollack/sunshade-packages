// Staged-burndown override: the ecosystem-standard set of judgment-call
// rules that run at warn while pre-existing backlogs burn down.
//
// Self-contained: both plugins are registered here so consumers never
// hit the flat-config trap where a rule reference fails because the
// plugin was defined in another object. Spread once, after all other
// config entries, so these severities win:
//
//   export default [...react, staged, { ignores: [...] }];
//
// The ratchet lives in each repo's lint script: eslint --max-warnings N.
// Each rule promotes to error as its count reaches zero. Promotion
// tracking lives in the ecosystem lint burndown epic.
import reactHooks from 'eslint-plugin-react-hooks';
import reactPlugin from 'eslint-plugin-react';

export const staged = {
  plugins: { 'react-hooks': reactHooks, react: reactPlugin },
  rules: {
    // Architectural: most hits need real type definitions, not hygiene.
    '@typescript-eslint/no-explicit-any': 'warn',
    // Each site is dead-code vs latent-bug judgment. The underscore
    // convention marks intentional bindings — keep options in sync
    // with the base config.
    '@typescript-eslint/no-unused-vars': [
      'warn',
      {
        argsIgnorePattern: '^_',
        varsIgnorePattern: '^_',
        caughtErrorsIgnorePattern: '^_',
      },
    ],
    // Mostly empty catch blocks needing swallow-or-handle decisions.
    'no-empty': 'warn',
    // Dep-array changes alter effect timing — per-site review.
    'react-hooks/exhaustive-deps': 'warn',
    // Control-flow-subtle assignment chains.
    'no-useless-assignment': 'warn',
    'react/no-unescaped-entities': 'warn',
  },
};

export default staged;
