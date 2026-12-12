import js from '@eslint/js';
import globals from 'globals';

// Только то, что ловит настоящие ошибки: необъявленные имена, опечатки,
// недостижимый код. Стиль не проверяется: комментарии и форматирование —
// дело автора, а не линтера.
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
