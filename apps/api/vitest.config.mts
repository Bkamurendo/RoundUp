import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC is used so Nest's decorator metadata is emitted under Vitest.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: { include: ['src/**/*.test.ts', 'test/**/*.test.ts'] },
});
