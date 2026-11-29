/**
 * Partner adapter interfaces and implementations (see docs/INTEGRATIONS.md).
 * NotificationAdapter is delivered early (M2, needed for OTP SMS); the rest arrive in M3.
 */
export const ADAPTER_KINDS = ['wallet', 'fund', 'kyc', 'notification'] as const;
export type AdapterKind = (typeof ADAPTER_KINDS)[number];

export * from './notification.js';
