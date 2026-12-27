/**
 * Code-style rules shared by backend/ and frontend/ (each app's eslint.config.mjs adds its parser and plugins).
 * Formatting itself (line breaks, indentation, quotes) is Prettier's job: see .prettierrc.json.
 *
 *  - constants: `const` for anything never reassigned, one declaration per line;
 *  - a blank line separates different kinds of statements: the constants of a function, then each block,
 *    `if`, loop and `return`; consecutive constants (or consecutive plain calls) stay together.
 */
export const styleRules = {
  'prefer-const': ['error', { destructuring: 'all' }],
  'one-var': ['error', 'never'],
  'no-var': 'error',
  '@stylistic/padding-line-between-statements': [
    'error',
    { blankLine: 'always', prev: 'directive', next: '*' },
    { blankLine: 'always', prev: 'import', next: '*' },
    { blankLine: 'any', prev: 'import', next: 'import' },
    { blankLine: 'always', prev: ['const', 'let', 'var'], next: '*' },
    { blankLine: 'always', prev: '*', next: ['const', 'let', 'var'] },
    { blankLine: 'any', prev: ['const', 'let', 'var'], next: ['const', 'let', 'var'] },
    { blankLine: 'always', prev: '*', next: ['return', 'throw', 'if', 'for', 'while', 'do', 'switch', 'try', 'block-like'] },
    { blankLine: 'always', prev: ['if', 'for', 'while', 'do', 'switch', 'try', 'block-like'], next: '*' },
    { blankLine: 'any', prev: 'case', next: '*' },
    { blankLine: 'any', prev: '*', next: ['case', 'default'] },
  ],
};
