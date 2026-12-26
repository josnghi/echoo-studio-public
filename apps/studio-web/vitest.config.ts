import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  root: import.meta.dirname,
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    // `.ts` as well as `.tsx`: the Studio's pure rules live in `studio-rules.ts` and are tested
    // there, without rendering a component to assert a decision that has nothing to do with one.
    include: ['./src/**/*.test.ts', './src/**/*.test.tsx'],
    testTimeout: 10_000,
  },
});
