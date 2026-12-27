// Base flat config: TypeScript-first strictness for all SunShade repos.
// Consumers extend or compose this; the react variant lives at
// '@digitalcanopy/eslint-config/react'.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export const base = tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/coverage/**',
      '**/*.d.ts',
      '**/.turbo/**',
      '**/.next/**',
      '**/public/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      // The leading-underscore convention marks intentionally unused bindings
      // (mock no-op parameters, required-but-unread interface members). The
      // marker IS the documentation; it is not suppression.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          varsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
        },
      ],
    },
  }
);

export default base;
