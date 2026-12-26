import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

function bundleBoundaryPlugin() {
  const forbidden = [
    'node:http',
    'node:fs',
    'node:sqlite',
    'FakeWorker',
    'StdioServerTransport',
    'control-plane.discovery.json',
    'serviceToken',
  ];
  return {
    name: 'echoo-browser-boundary',
    closeBundle() {
      const outputRoot = path.resolve(import.meta.dirname, '..', '..', 'dist-web');
      const files = readdirSync(path.join(outputRoot, 'assets'));
      const bundle = files
        .filter((file) => file.endsWith('.js'))
        .map((file) => readFileSync(path.join(outputRoot, 'assets', file), 'utf8'))
        .join('\n');
      const violation = forbidden.find((value) => bundle.includes(value));
      if (violation) throw new Error(`Browser bundle boundary violation: ${violation}`);
    },
  };
}

export default defineConfig({
  plugins: [react(), bundleBoundaryPlugin()],
  build: {
    outDir: '../../dist-web',
    emptyOutDir: true,
    sourcemap: false,
  },
});
