import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Resolve @boltabiz/shared to its TypeScript source during tests (node runs via Vite's SSR resolver).
  ssr: {
    resolve: { conditions: ['source'], externalConditions: ['source'] },
  },
  test: {
    include: ['test/**/*.test.ts', 'src/**/*.test.ts'],
    environment: 'node',
  },
});
