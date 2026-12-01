import { defineConfig } from 'vitest/config';

// `pnpm test`: the suites against the in-process mock partners (proves suites and mock agree).
export default defineConfig({
  test: { include: ['src/**/*.test.ts'], testTimeout: 30_000 },
});
