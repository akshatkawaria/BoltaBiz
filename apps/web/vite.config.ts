import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// The API is reached through the dev proxy, so the browser only ever talks to one origin
// and no API secrets or URLs are baked into the client bundle.
const apiTarget = process.env.API_PROXY_TARGET ?? 'http://localhost:4000';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    // Use @boltabiz/shared TypeScript sources directly.
    conditions: ['source'],
  },
  // Vitest's node environment resolves through Vite's SSR resolver.
  ssr: {
    resolve: { conditions: ['source'], externalConditions: ['source'] },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: apiTarget, changeOrigin: false },
    },
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
