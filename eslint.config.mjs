import tseslint from 'typescript-eslint';

const bannedModules = ['child_process', 'http', 'https', 'dgram', 'tls', 'vm', 'worker_threads', 'http2', 'cluster'];
const bannedGlobals = ['fetch', 'XMLHttpRequest', 'WebSocket', 'eval', 'Function'];
const bannedProperties = ['innerHTML', 'outerHTML', 'insertAdjacentHTML'];

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'main.js'] },
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-assertions': ['error', { assertionStyle: 'never' }],
      '@typescript-eslint/no-non-null-assertion': 'error',
      'no-eval': 'error',
      'no-implied-eval': 'error',
      'no-new-func': 'error',
      'no-restricted-imports': [
        'error',
        {
          paths: bannedModules.flatMap((name) => [
            { name, message: `${name} is not allowed.` },
            { name: `node:${name}`, message: `${name} is not allowed.` },
          ]),
        },
      ],
      'no-restricted-globals': [
        'error',
        ...bannedGlobals.map((name) => ({ name, message: `${name} is not allowed.` })),
      ],
      'no-restricted-properties': [
        'error',
        ...bannedProperties.map((property) => ({ property, message: `${property} is not allowed.` })),
        ...['fetch', 'XMLHttpRequest', 'WebSocket', 'eval', 'Function'].flatMap((property) =>
          ['globalThis', 'window', 'self'].map((object) => ({ object, property, message: `${property} is not allowed.` })),
        ),
      ],
    },
  },
  {
    files: ['**/*.mjs'],
    extends: [tseslint.configs.disableTypeChecked],
  },
);
