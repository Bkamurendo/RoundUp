import { defineConfig } from 'vitest/config';

// `pnpm --filter @roundup/conformance sandbox`: the suites against CONFORMANCE_TARGET
// (src/targets/<name>.ts). Partner sandboxes are slow; generous timeouts.
export default defineConfig({
  test: {
    include: ['src/sandbox.conformance.ts'],
    testTimeout: 5 * 60_000,
    hookTimeout: 5 * 60_000,
    fileParallelism: false,
  },
});
