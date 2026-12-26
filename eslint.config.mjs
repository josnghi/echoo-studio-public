import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';

const forbiddenRuntimeImports = {
  paths: [
    'node:http',
    'node:https',
    'node:net',
    'node:tls',
    'node:http2',
    'node:dgram',
    'node:child_process',
    'http',
    'https',
    'net',
    'tls',
    'http2',
    'dgram',
    'child_process',
    'cross-spawn',
    'openai',
    'googleapis',
    'playwright',
    'playwright-core',
    '@playwright/test',
    'puppeteer',
    'puppeteer-core',
  ],
  patterns: [
    '@google/**',
    '@anthropic-ai/**',
    '@modelcontextprotocol/sdk/server/sse*',
    '@modelcontextprotocol/sdk/server/streamableHttp*',
    '@modelcontextprotocol/sdk/server/websocket*',
    '@modelcontextprotocol/sdk/client/sse*',
    '@modelcontextprotocol/sdk/client/streamableHttp*',
    '@modelcontextprotocol/sdk/client/websocket*',
  ],
};

const restrictedImports = (...patterns) => [
  'error',
  {
    paths: forbiddenRuntimeImports.paths,
    patterns: [...forbiddenRuntimeImports.patterns, ...patterns],
  },
];

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'dist-web/**',
      'coverage/**',
      'node_modules/**',
      '.npm-cache/**',
      '.playwright-browsers/**',
      'test-results/**',
      'playwright-report/**',
      'tmp/**',
      '.tmp/**',
      '.cache/**',
      'eslint.config.mjs',
    ],
  },
  eslint.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/consistent-type-definitions': 'off',
      '@typescript-eslint/array-type': 'off',
      '@typescript-eslint/no-deprecated': 'off',
      '@typescript-eslint/no-unnecessary-type-parameters': 'off',
      '@typescript-eslint/non-nullable-type-assertion-style': 'off',
      '@typescript-eslint/no-unnecessary-condition': 'off',
      '@typescript-eslint/no-confusing-void-expression': 'off',
      '@typescript-eslint/require-await': 'off',
    },
  },
  {
    files: ['apps/**/*.{ts,tsx}', 'packages/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': restrictedImports(),
    },
  },
  {
    files: ['packages/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': restrictedImports('**/apps/**'),
    },
  },
  {
    files: ['packages/application/**/*.ts'],
    rules: {
      'no-restricted-imports': restrictedImports('**/apps/**', '**/persistence/src/**'),
    },
  },
  {
    files: ['packages/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...forbiddenRuntimeImports.paths,
            'node:sqlite',
            'node:fs',
            'node:fs/promises',
            'sqlite',
            'fs',
            'fs/promises',
          ],
          patterns: [
            ...forbiddenRuntimeImports.patterns,
            '**/apps/**',
            '**/persistence/**',
            '**/mcp-contracts/**',
            '**/asset-store/**',
            '@modelcontextprotocol/sdk/**',
          ],
        },
      ],
    },
  },
  {
    // The whole MCP process is a client of the control plane, not an owner of runtime
    // infrastructure. Patterns match the raw specifier, so both the workspace-rooted form
    // ('**/packages/persistence/**') and the relative form a real violation would use
    // ('../../control-plane/src/runtime') are covered.
    files: ['apps/mcp-server/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': restrictedImports(
        '**/control-plane/**',
        '**/persistence/**',
        '**/asset-store/**',
        '**/adapters/**',
        '**/worker/**',
        '**/packages/persistence/**',
        '**/packages/asset-store/**',
        '**/packages/adapters/**',
        '**/apps/worker/**',
        '**/apps/control-plane/**',
      ),
    },
  },
  {
    // The one narrow zone where browser automation is permitted, exactly the shape of the
    // `node:http` exceptions below: a named path, not a relaxed rule. Playwright and the
    // `@playwright/**` pattern are removed here and nowhere else; every other forbidden import,
    // including every live provider SDK, still applies, so this zone cannot become a place where a
    // model call is made to decide an interaction (D-057).
    files: ['apps/browser-worker/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: forbiddenRuntimeImports.paths.filter(
            (item) => item !== 'playwright' && item !== '@playwright/test',
          ),
          patterns: forbiddenRuntimeImports.patterns,
        },
      ],
    },
  },
  {
    files: ['packages/loopback-transport/src/server/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: forbiddenRuntimeImports.paths.filter(
            (item) => item !== 'node:http' && item !== 'http',
          ),
          patterns: forbiddenRuntimeImports.patterns,
        },
      ],
    },
  },
  {
    files: ['packages/loopback-transport/src/service-client/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: forbiddenRuntimeImports.paths.filter(
            (item) => item !== 'node:http' && item !== 'http',
          ),
          patterns: forbiddenRuntimeImports.patterns,
        },
      ],
    },
  },
  {
    // Narrow, argument-array-only Windows process boundaries for ACL establishment, explicit
    // stopped storage migration, and recorded export open actions. Shell execution remains absent.
    files: [
      'packages/loopback-transport/src/bootstrap/index.ts',
      'packages/persistence/src/storage-migration.ts',
      'apps/control-plane/src/project-export.ts',
      // M07 2a: the one ffmpeg/ffprobe process boundary (hidden, timed, fixed argument arrays).
      'packages/adapters/src/media-tooling.ts',
      // WS-SUP: the one AI supplier CLI process boundary (hidden, timed, fixed argument arrays).
      'packages/adapters/src/supplier-cli/process.ts',
    ],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: forbiddenRuntimeImports.paths.filter(
            (item) => item !== 'node:child_process' && item !== 'child_process',
          ),
          patterns: forbiddenRuntimeImports.patterns,
        },
      ],
    },
  },
  {
    files: ['apps/studio-web/src/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: forbiddenRuntimeImports.paths,
          patterns: [
            ...forbiddenRuntimeImports.patterns,
            '**/loopback-transport/src/server/**',
            '**/loopback-transport/src/service-client/**',
            '**/persistence/**',
            '**/apps/worker/**',
            '@modelcontextprotocol/sdk/**',
          ],
        },
      ],
    },
  },
  {
    files: ['tests/**/*.{ts,tsx}', 'apps/studio-web/src/**/*.test.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/unbound-method': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/restrict-template-expressions': 'off',
    },
  },
  {
    files: ['tests/unit/**/*.{ts,tsx}', 'tests/integration/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: ['playwright', '@playwright/test', 'puppeteer'],
          patterns: ['@playwright/**', 'selenium-webdriver/**', 'webdriverio/**'],
        },
      ],
    },
  },
);
