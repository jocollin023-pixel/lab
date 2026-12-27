// Lint = the shared code-style rules (../eslint.style.mjs). Type checking is `npm run typecheck`; formatting is Prettier.
import stylistic from '@stylistic/eslint-plugin';
import tseslint from 'typescript-eslint';
import { styleRules } from '../eslint.style.mjs';

export default tseslint.config(
  { ignores: ['node_modules/', 'dist/', '.next/', 'next-env.d.ts'] },
  {
    files: ['src/**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { '@stylistic': stylistic, '@typescript-eslint': tseslint.plugin },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: { ...styleRules, '@typescript-eslint/no-require-imports': 'error' },
  },
);
