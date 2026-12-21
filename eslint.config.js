import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const referenceIsReadOnly = {
  group: ['**/reference/**'],
  message: 'reference/base44 is a read-only reference: never import from it (CLAUDE.md).',
};
const sharedCodeNotInApi = {
  group: ['**/api/**'],
  message: 'api/ holds thin route files only; shared code lives in server/ (CLAUDE.md).',
};

export default defineConfig(
  globalIgnores([
    'reference/',
    'docs/private/',
    'node_modules/',
    'dist/',
    'coverage/',
    'playwright-report/',
    'test-results/',
    '.pglite/',
  ]),
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      globals: globals.node,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    // Plain JavaScript, including the screens ported from the reference as .jsx: linted, not type-checked.
    files: ['**/*.js', '**/*.mjs', '**/*.cjs', '**/*.jsx'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    // The browser app.
    files: ['src/**/*.{js,jsx,ts,tsx}'],
    ignores: ['src/engine/**'],
    languageOptions: { globals: globals.browser },
    plugins: { 'react-hooks': reactHooks },
    rules: { 'react-hooks/rules-of-hooks': 'error' },
  },
  {
    rules: {
      'no-restricted-imports': ['error', { patterns: [referenceIsReadOnly, sharedCodeNotInApi] }],
      // A leading underscore marks a parameter kept for its signature, such as a stub's.
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    // On Vercel each api/ file is a function of its own: shared code lives in server/.
    files: ['api/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            referenceIsReadOnly,
            sharedCodeNotInApi,
            {
              regex: '^\\./',
              message: 'An api/ file never imports another one: move shared code to server/ (CLAUDE.md).',
            },
          ],
        },
      ],
    },
  },
  {
    // Stubs in tests return promises to match async interfaces without awaiting anything.
    files: ['tests/**', 'e2e/**'],
    rules: { '@typescript-eslint/require-await': 'off' },
  },
  {
    // The browser talks to the server only through src/lib/api.ts, and never to the database.
    files: ['src/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            referenceIsReadOnly,
            sharedCodeNotInApi,
            {
              group: ['**/server/**'],
              message: 'server/ is server-only; the browser uses src/lib/api.ts.',
            },
            {
              group: ['@neondatabase/*', '@electric-sql/*'],
              message: 'The browser never talks to the database.',
            },
          ],
        },
      ],
    },
  },
  {
    // Game rules are pure functions: time and randomness come in as arguments (CLAUDE.md).
    files: ['src/engine/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
          message: 'The engine takes now as an argument.',
        },
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: 'The engine takes now as an argument.',
        },
        {
          selector: "CallExpression[callee.object.name='Math'][callee.property.name='random']",
          message: 'Randomness is injected into the engine.',
        },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'fetch', message: 'The engine does no I/O.' },
        { name: 'process', message: 'The engine does no I/O.' },
        { name: 'setTimeout', message: 'The engine does no I/O.' },
        { name: 'setInterval', message: 'The engine does no I/O.' },
      ],
    },
  },
);
