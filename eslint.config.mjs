import js from '@eslint/js';
import globals from 'globals';

// Only what catches real mistakes: undeclared names, typos, unreachable
// code. The style is not checked: the comments and the formatting are the
// business of the author, not of the linter.
export default [
  { ignores: ['node_modules/**', 'dist/**', 'src/renderer/**', 'site/**', 'renderer/**'] },
  js.configs.recommended,
  {
    files: ['**/*.js', '**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: { ...globals.node } },
    rules: {
      'no-empty': ['error', { allowEmptyCatch: true }],
      'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none' }],
    },
  },
  { files: ['**/*.mjs'], languageOptions: { sourceType: 'module', globals: { ...globals.node } } },
];
