import { describe, it } from 'vitest';
import { fundConformance } from './fund.suite.js';
import type { FundHarness, WalletHarness } from './harness.js';
import { walletConformance } from './wallet.suite.js';

/**
 * Runs the suites against CONFORMANCE_TARGET: a module in `src/targets/` exporting
 * `walletHarness()` and/or `fundHarness()` (docs/PARTNER_INTEGRATION.md).
 */
const target = process.env.CONFORMANCE_TARGET ?? 'mock';
const mod = (await import(
  /* @vite-ignore */ new URL(`./targets/${target}.ts`, import.meta.url).href
)) as {
  walletHarness?: () => Promise<WalletHarness>;
  fundHarness?: () => Promise<FundHarness>;
};
if (mod.walletHarness) walletConformance(mod.walletHarness);
if (mod.fundHarness) fundConformance(mod.fundHarness);
if (!mod.walletHarness && !mod.fundHarness) {
  describe(target, () => {
    it('exports walletHarness() or fundHarness()', () => {
      throw new Error(`src/targets/${target}.ts exports no harness`);
    });
  });
}
