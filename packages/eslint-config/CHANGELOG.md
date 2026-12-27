# @digitalcanopy/eslint-config

## 0.2.0

### Minor Changes

- 780f4c5: Add `./staged` export: the self-contained staged-burndown override block for the ecosystem lint rollout. Registers both `react-hooks` and `react` plugins in-object so consumers never hit the flat-config plugin-resolution trap; spread once after all other config entries. Also adds `eslint-plugin-react` as a dependency so the staged set's `react/no-unescaped-entities` resolves in non-Next.js repos.
