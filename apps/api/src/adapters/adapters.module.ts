import { Global, Module } from '@nestjs/common';
import {
  type FundAdapter,
  type KycAdapter,
  MockPartnersFundAdapter,
  MockPartnersKycAdapter,
  MockPartnersWalletAdapter,
  type WalletAdapter,
} from '@roundup/adapters';
import type { AppConfig } from '@roundup/shared';
import { APP_CONFIG } from '../config.module.js';

/** Wallet adapters keyed by the provider slug used in webhook URLs (`/webhooks/wallet/{slug}`). */
export const WALLET_ADAPTERS = Symbol('WALLET_ADAPTERS');
export const FUND_ADAPTER = Symbol('FUND_ADAPTER');
/** KYC adapters keyed by provider slug (`/webhooks/kyc/{slug}`). */
export const KYC_ADAPTERS = Symbol('KYC_ADAPTERS');

export type AdapterRegistry<T> = ReadonlyMap<string, T>;

const notImplemented = (kind: string, value: string): never => {
  throw new Error(
    `${kind}="${value}" is not implemented (only "mock" exists until partner APIs are available)`,
  );
};

const mockOpts = (c: AppConfig) => ({
  baseUrl: c.MOCK_PARTNERS_URL,
  webhookSecret: c.WEBHOOK_SHARED_SECRET,
});

export function createWalletAdapters(c: AppConfig): AdapterRegistry<WalletAdapter> {
  if (c.WALLET_ADAPTER !== 'mock') notImplemented('WALLET_ADAPTER', c.WALLET_ADAPTER);
  return new Map([['mock', new MockPartnersWalletAdapter(mockOpts(c))]]);
}

export function createFundAdapter(c: AppConfig): FundAdapter {
  if (c.FUND_ADAPTER !== 'mock') notImplemented('FUND_ADAPTER', c.FUND_ADAPTER);
  return new MockPartnersFundAdapter(mockOpts(c));
}

export function createKycAdapters(c: AppConfig): AdapterRegistry<KycAdapter> {
  if (c.KYC_ADAPTER !== 'mock') notImplemented('KYC_ADAPTER', c.KYC_ADAPTER);
  return new Map([['mock', new MockPartnersKycAdapter(mockOpts(c))]]);
}

/** All partner calls go through these adapters (CLAUDE.md rule 6). */
@Global()
@Module({
  providers: [
    { provide: WALLET_ADAPTERS, inject: [APP_CONFIG], useFactory: createWalletAdapters },
    { provide: FUND_ADAPTER, inject: [APP_CONFIG], useFactory: createFundAdapter },
    { provide: KYC_ADAPTERS, inject: [APP_CONFIG], useFactory: createKycAdapters },
  ],
  exports: [WALLET_ADAPTERS, FUND_ADAPTER, KYC_ADAPTERS],
})
export class AdaptersModule {}
