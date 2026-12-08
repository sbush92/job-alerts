// @ts-check
import { readdirSync } from 'node:fs';
import { builtinModules } from 'node:module';
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Dependency rules from AGENTS.md. Flat-config options for the same rule replace each other
// instead of merging, so every file group gets its complete option set from `rules()`.
const APPS = ['api', 'web', 'worker'];
const WORKSPACE_PACKAGES = readdirSync(new URL('./packages', import.meta.url));
const TEST_FILES = ['**/*.test.ts', '**/*.test.tsx'];
/** @param {string} text */
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * @param {object} options
 * @param {string[]} [options.otherApps] apps this file must not import
 * @param {boolean} [options.noApps] packages must not import any app
 * @param {boolean} [options.noProcessModule] block `node:process` (env access through the module)
 * @param {boolean} [options.sharedOnly] browser-safe: no Node built-ins, no workspace packages
 * @param {boolean} [options.testOnly] block imports that only test files may use
 * @param {boolean} [options.noProcessEnv] block `process.env`
 * @param {boolean} [options.noProcessGlobal] block the `process` global
 */
function rules({
  otherApps = [],
  noApps = false,
  noProcessModule = false,
  sharedOnly = false,
  testOnly = false,
  noProcessEnv = false,
  noProcessGlobal = false,
}) {
  /** @type {Array<{ group?: string[]; regex?: string; message: string }>} */
  const patterns = [];
  if (otherApps.length > 0) {
    patterns.push(
      {
        group: otherApps.flatMap((app) => [`@job-alerts/${app}`, `@job-alerts/${app}/**`]),
        message: 'Apps never import from each other. Share code through packages/*.',
      },
      {
        regex: `^(\\.\\./)+(apps/)?(${otherApps.join('|')})(/|$)`,
        message: 'Apps never import from each other. Share code through packages/*.',
      },
    );
  }
  if (noApps) {
    patterns.push(
      {
        group: APPS.flatMap((app) => [`@job-alerts/${app}`, `@job-alerts/${app}/**`]),
        message: 'Packages never import from apps.',
      },
      { regex: '^(\\.\\./)+apps/', message: 'Packages never import from apps.' },
    );
  }
  if (noProcessModule) {
    patterns.push({
      regex: '^(node:)?process$',
      message: 'Only apps and src/bin entry points read the environment (process.env).',
    });
  }
  if (sharedOnly) {
    const builtins = builtinModules.map(escapeRegex).join('|');
    patterns.push(
      {
        regex: `^(node:|(${builtins})(/|$))`,
        message: 'packages/shared is browser-safe: no Node built-in modules (node:fs, fs, ...).',
      },
      {
        group: ['@job-alerts/*'],
        message: 'packages/shared may not import other workspace packages.',
      },
      {
        regex: `^(\\.\\./)+(packages/)?(${WORKSPACE_PACKAGES.join('|')})(/|$)`,
        message: 'packages/shared may not import other workspace packages.',
      },
    );
  }
  if (testOnly) {
    patterns.push({
      regex: '^(\\.\\./)+(packages/)?(test-utils|harness)(/|$)',
      message: 'test-utils and harness may only be imported from test files.',
    });
    patterns.push({
      group: [
        '@job-alerts/test-utils',
        '@job-alerts/test-utils/**',
        '@job-alerts/harness',
        '@job-alerts/harness/**',
      ],
      message: 'test-utils and harness may only be imported from test files.',
    });
  }
  /** @type {import('eslint').Linter.RulesRecord} */
  const result = {
    'no-restricted-imports': patterns.length > 0 ? ['error', { patterns }] : 'off',
    'no-restricted-properties': noProcessEnv
      ? [
          'error',
          {
            object: 'process',
            property: 'env',
            message: 'Only apps and src/bin entry points read process.env.',
          },
          {
            object: 'globalThis',
            property: 'process',
            message: 'Only apps and src/bin entry points read process.env.',
          },
        ]
      : 'off',
    'no-restricted-globals': noProcessGlobal
      ? ['error', { name: 'process', message: 'packages/shared may not use process.' }]
      : 'off',
  };
  return result;
}

/**
 * Non-test files get the test-only import ban; test files get everything else.
 * @param {string[]} dirs
 * @param {Parameters<typeof rules>[0]} options
 * @param {{ ignores?: string[] }} [extra]
 * @returns {import('eslint').Linter.Config[]}
 */
function scope(dirs, options, extra = {}) {
  return [
    {
      files: dirs.map((dir) => `${dir}/**/*.{ts,tsx}`),
      ignores: [...TEST_FILES, ...(extra.ignores ?? [])],
      rules: rules({ ...options, testOnly: true }),
    },
    {
      files: dirs.flatMap((dir) => TEST_FILES.map((glob) => `${dir}/${glob}`)),
      ...(extra.ignores ? { ignores: extra.ignores } : {}),
      rules: rules(options),
    },
  ];
}

const packageRules = { noApps: true, noProcessModule: true, noProcessEnv: true };
const dependencyRules = [
  ...APPS.flatMap((app) => scope([`apps/${app}`], { otherApps: APPS.filter((a) => a !== app) })),
  ...scope(['packages'], packageRules),
  ...scope(['packages/shared'], { ...packageRules, sharedOnly: true, noProcessGlobal: true }),
  // Command-line entry points under packages/*/src/bin/ may read the environment.
  ...scope(['packages/*/src/bin'], { noApps: true }, { ignores: ['packages/shared/**'] }),
];

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/',
      '**/dist/',
      '**/.next/',
      '**/coverage/',
      'playwright-report/',
      'test-results/',
      'blob-report/',
      'job-alerts/',
      'test-fixtures/',
      'packages/db/migrations/',
      // Claude Code session worktrees: full copies of the repo (AGENTS.md Guardrails).
      '.claude/worktrees/',
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  ...dependencyRules,
  prettier,
);
