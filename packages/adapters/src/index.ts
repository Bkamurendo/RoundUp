/**
 * Partner adapter interfaces and implementations (see docs/INTEGRATIONS.md).
 * `MockPartners*` adapters talk to the `apps/mock-partners` HTTP service; real partner adapters
 * implement the same interfaces later without domain changes.
 */
export const ADAPTER_KINDS = ['wallet', 'fund', 'kyc', 'notification'] as const;
export type AdapterKind = (typeof ADAPTER_KINDS)[number];

export * from './fund.js';
export * from './http.js';
export * from './kyc.js';
export * from './notification.js';
export * from './storage.js';
export * from './wallet.js';
export * from './webhook-signing.js';
