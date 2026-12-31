import { env } from 'node:process';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 4173,
    strictPort: true,
  },
  preview: {
    port: 4173,
    strictPort: true,
  },
  test: {
    exclude: ['e2e/**', 'node_modules/**', 'dist/**'],
    environment: 'jsdom',
    // Reuse a worker on busy local machines. Each suite still gets its own
    // VM context and jsdom window. Normal CI keeps Vitest's default.
    ...(env.MEMOAR_SLOW_TEST_HOST === '1' ? { pool: 'vmThreads' as const, maxWorkers: 1 } : {}),
    // Allow time for cold jsdom workers on busy development machines.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    teardownTimeout: 30_000,
    globals: true,
    setupFiles: './src/setupTests.ts',
    css: true,
  },
});
