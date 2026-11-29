/**
 * Partner adapter interfaces and implementations (see docs/INTEGRATIONS.md).
 * Interfaces and mock implementations are delivered in milestone M3.
 */
export const ADAPTER_KINDS = ['wallet', 'fund', 'kyc', 'notification'] as const;
export type AdapterKind = (typeof ADAPTER_KINDS)[number];
