/**
 * ESLint config for the Navicat clone.
 *
 * Goals:
 *   - Catch common bugs (unused vars, wrong hook deps, no-undef in TS code)
 *   - Avoid being too noisy on a large existing code base — this is a baseline
 *     that the team can tighten incrementally.
 *
 * Run:
 *   npm run lint        # check
 *   npm run lint:fix    # auto-fix what can be fixed
 */

module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
    ecmaFeatures: { jsx: true }
  },
  env: {
    browser: true,
    node: true,
    es2022: true
  },
  plugins: ['@typescript-eslint', 'react', 'react-hooks'],
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended',
    'plugin:react/recommended',
    'plugin:react-hooks/recommended'
  ],
  settings: {
    react: { version: 'detect' }
  },
  ignorePatterns: [
    'dist',
    'dist-electron',
    'node_modules',
    'release',
    'userdata',
    '**/*.d.ts',
    'vite.config.js',
    'vite.config.d.ts'
  ],
  rules: {
    // TypeScript handles undefined names; ESLint's no-undef is noisy on JSX
    'no-undef': 'off',
    // Allow explicit `any` (we have a lot of dynamic IPC payloads)
    '@typescript-eslint/no-explicit-any': 'off',
    // Don't fail on unused locals / params with leading underscore
    '@typescript-eslint/no-unused-vars': ['warn', {
      argsIgnorePattern: '^_',
      varsIgnorePattern: '^_',
      ignoreRestSiblings: true
    }],
    // React 17+ JSX runtime: no need to import React in scope
    'react/react-in-jsx-scope': 'off',
    'react/prop-types': 'off',
    // Hooks rules stay strict — they catch real bugs
    'react-hooks/rules-of-hooks': 'error',
    'react-hooks/exhaustive-deps': 'warn',
    // Quality / safety guards
    'no-eval': 'error',
    'no-implied-eval': 'error',
    'no-console': ['warn', { allow: ['warn', 'error', 'info'] }],
    'eqeqeq': ['error', 'always', { null: 'ignore' }]
  },
  overrides: [
    {
      // Test files — relax a few rules
      files: ['**/*.test.ts', '**/*.test.tsx'],
      rules: {
        '@typescript-eslint/no-non-null-assertion': 'off'
      }
    },
    {
      // Electron main / preload run in node, not browser
      files: ['electron/**/*.ts'],
      env: { browser: false, node: true }
    }
  ]
};
