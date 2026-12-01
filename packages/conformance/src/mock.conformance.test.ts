import { fundConformance } from './fund.suite.js';
import { fundHarness, walletHarness } from './targets/mock.js';
import { walletConformance } from './wallet.suite.js';

// The suites against the mock partners: proves the suites work and that the mock behaves like
// the partners the platform expects. Real partners: `pnpm --filter @roundup/conformance sandbox`.
walletConformance(walletHarness);
fundConformance(fundHarness);
