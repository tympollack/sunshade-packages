import { defineConfig } from 'tsup';

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/hash.ts',
    'src/otp.ts',
    'src/cookies.ts',
    'src/roles.ts',
  ],
  dts: true,
  format: ['cjs', 'esm'],
  splitting: true,
  clean: true,
});
