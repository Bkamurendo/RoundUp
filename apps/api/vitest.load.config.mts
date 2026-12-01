import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Load tests (`pnpm --filter @roundup/api load:sweep`). Not part of `pnpm test`.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['load/**/*.load.ts'],
    globalSetup: ['test/global-setup.ts'],
    testTimeout: 3 * 60 * 60_000,
    hookTimeout: 30 * 60_000,
  },
});
