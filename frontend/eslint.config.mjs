// Lint = the shared code-style rules (../eslint.style.mjs) plus React hook and Next.js checks.
// Type checking is `npm run typecheck`; formatting is Prettier.
import nextPlugin from '@next/eslint-plugin-next';
import stylistic from '@stylistic/eslint-plugin';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';
import { styleRules } from '../eslint.style.mjs';

export default tseslint.config(
  { ignores: ['node_modules/', '.next/', 'next-env.d.ts'] },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: { parser: tseslint.parser },
    plugins: { '@stylistic': stylistic, 'react-hooks': reactHooks, '@next/next': nextPlugin },
    rules: {
      ...styleRules,
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      // notebook outputs and avatars are data: URLs or same-origin API images: next/image cannot optimize them
      '@next/next/no-img-element': 'off',
    },
  },
);
