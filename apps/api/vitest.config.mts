import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC is used so Nest's decorator metadata is emitted under Vitest.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    globalSetup: ['test/global-setup.ts'],
    testTimeout: 20_000,
    hookTimeout: 60_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/generated/**', 'src/main.ts', 'src/openapi.ts', 'src/**/*.test.ts'],
    },
  },
});
