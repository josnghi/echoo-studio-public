import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // Build output contains emitted scale tests; execute only their TypeScript sources.
    exclude: [...configDefaults.exclude, 'dist/**'],
    testTimeout: 10_000,
    hookTimeout: 10_000,
    coverage: { provider: 'v8', reporter: ['text', 'json-summary'] },
  },
});
