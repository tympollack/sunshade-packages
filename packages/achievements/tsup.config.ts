import { defineConfig } from 'tsup';

export default defineConfig({
  entry: [
    'src/index.ts',
    'src/schemas.ts',
    'src/rarity.ts',
    'src/tracks.ts',
    'src/evaluator.ts',
    'src/adapters/index.ts',
  ],
  dts: true,
  format: ['cjs', 'esm'],
  minify: true,
  clean: true,
});
