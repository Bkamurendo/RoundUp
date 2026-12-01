import { z } from 'zod';

/** Request schemas for API v1 (docs/API.md). Shared by the API, admin and mobile clients. */

export const deviceIdSchema = z
  .string()
  .min(8)
  .max(128)
  .regex(/^[A-Za-z0-9._:-]+$/, 'deviceId may contain letters, digits and . _ : -');

export const otpRequestSchema = z.object({
  phone: z.string().min(6).max(20),
});
export type OtpRequest = z.infer<typeof otpRequestSchema>;

export const otpVerifySchema = z.object({
  phone: z.string().min(6).max(20),
  code: z.string().regex(/^\d{6}$/, 'code must be 6 digits'),
  deviceId: deviceIdSchema,
  deviceLabel: z.string().max(64).optional(),
});
export type OtpVerify = z.infer<typeof otpVerifySchema>;

export const pinSchema = z.object({
  pin: z.string().regex(/^\d{4,6}$/, 'PIN must be 4 to 6 digits'),
});
export type PinBody = z.infer<typeof pinSchema>;

export const refreshSchema = z.object({
  refreshToken: z.string().min(20).max(256),
  deviceId: deviceIdSchema,
});
export type RefreshBody = z.infer<typeof refreshSchema>;

/** Consent types a user grants directly in the app (TXN_READ/DEBIT_MANDATE come from partners). */
export const USER_CONSENT_TYPES = ['TERMS', 'RISK', 'DATA'] as const;
export type UserConsentType = (typeof USER_CONSENT_TYPES)[number];

export const consentsSchema = z.object({
  consents: z
    .array(z.object({ type: z.enum(USER_CONSENT_TYPES), version: z.string().min(1).max(32) }))
    .min(1)
    .max(USER_CONSENT_TYPES.length),
});
export type ConsentsBody = z.infer<typeof consentsSchema>;

// ---------- KYC ----------

export const KYC_DOCUMENT_KINDS = ['ID_IMAGE', 'SELFIE'] as const;
export const KYC_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

export const kycUploadSchema = z.object({
  kind: z.enum(KYC_DOCUMENT_KINDS),
  contentType: z.enum(KYC_CONTENT_TYPES),
});
export type KycUploadBody = z.infer<typeof kycUploadSchema>;

/** Zimbabwe national ID, e.g. 63-123456A78 or 63123456A78 (separators optional). */
export const ZW_NATIONAL_ID = /^\d{2}[\s-]?\d{6,7}[\s-]?[A-Za-z][\s-]?\d{2}$/;

export const kycSubmitSchema = z
  .object({
    fullName: z.string().trim().min(3).max(100),
    dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'dob must be YYYY-MM-DD'),
    idNumber: z.string().trim().regex(ZW_NATIONAL_ID, 'idNumber is not a valid national ID'),
    idImageUploadId: z.uuid().optional(),
    selfieUploadId: z.uuid().optional(),
  })
  .refine((b) => Boolean(b.idImageUploadId) === Boolean(b.selfieUploadId), {
    message: 'idImageUploadId and selfieUploadId must be provided together',
    path: ['selfieUploadId'],
  });
export type KycSubmitBody = z.infer<typeof kycSubmitSchema>;

/** Canonical form used for hashing/duplicate detection: uppercase, letters and digits only. */
export const normaliseIdNumber = (id: string): string =>
  id.replace(/[^0-9A-Za-z]/g, '').toUpperCase();

// ---------- Payment sources ----------

export const sourceStartSchema = z.object({
  /** Provider slug, e.g. "mock" (later "ecocash", "onemoney", …). */
  provider: z
    .string()
    .min(2)
    .max(32)
    .regex(/^[a-z0-9_-]+$/),
  type: z.enum(['WALLET', 'BANK']),
  account: z.string().trim().min(6).max(34),
});
export type SourceStartBody = z.infer<typeof sourceStartSchema>;

// ---------- Admin ----------

export const ADMIN_ROLES = ['OPS', 'COMPLIANCE', 'ADMIN', 'READ_ONLY'] as const;
export type AdminRoleName = (typeof ADMIN_ROLES)[number];

export const adminKycDecisionSchema = z.object({
  decision: z.enum(['APPROVED', 'REJECTED']),
  reason: z.string().trim().min(3).max(500),
});
export type AdminKycDecisionBody = z.infer<typeof adminKycDecisionSchema>;

export const adminUnmaskSchema = z.object({
  reason: z.string().trim().min(10).max(500),
});
export type AdminUnmaskBody = z.infer<typeof adminUnmaskSchema>;

// ---------- Round-ups ----------

export const roundUpSettingsSchema = z.object({
  multiplier: z.number().int().min(1).max(10),
  weeklyCapCents: z.number().int().min(0),
  topupCents: z.number().int().min(0),
  paused: z.boolean(),
});
export type RoundUpSettingsBody = z.infer<typeof roundUpSettingsSchema>;

export const ROUNDUP_STATUSES = ['PENDING', 'SWEPT', 'CANCELLED', 'ROLLED_OVER'] as const;

// ---------- Goals ----------

export const goalSchema = z.object({
  name: z.string().trim().min(1).max(50),
  targetCents: z.number().int().min(100).max(100_000_000),
});
export type GoalBody = z.infer<typeof goalSchema>;

// ---------- Withdrawals ----------

export const withdrawalSchema = z
  .object({
    destinationSourceId: z.uuid(),
    amountCents: z.number().int().min(1).optional(),
    all: z.literal(true).optional(),
  })
  .refine((b) => (b.amountCents === undefined) !== (b.all === undefined), {
    message: 'Provide either amountCents or all=true',
    path: ['amountCents'],
  });
export type WithdrawalBody = z.infer<typeof withdrawalSchema>;

export const idempotencyKeySchema = z
  .string()
  .min(8)
  .max(100)
  .regex(/^[A-Za-z0-9._:-]+$/);

// ---------- Support ----------

export const TICKET_CATEGORIES = [
  'ACCOUNT',
  'KYC',
  'ROUNDUPS',
  'SWEEP',
  'WITHDRAWAL',
  'OTHER',
] as const;

export const ticketSchema = z.object({
  category: z.enum(TICKET_CATEGORIES),
  message: z.string().trim().min(5).max(2000),
});
export type TicketBody = z.infer<typeof ticketSchema>;

export const ticketReplySchema = z.object({ message: z.string().trim().min(1).max(2000) });
export type TicketReplyBody = z.infer<typeof ticketReplySchema>;

// ---------- Admin ----------

export const adminSignInSchema = z.object({
  email: z.email(),
  token: z.string().min(10).max(200),
  code: z.string().regex(/^\d{6}$/, 'code must be 6 digits'),
});
export type AdminSignInBody = z.infer<typeof adminSignInSchema>;

/** Any admin action that needs a written reason (resolve, retry, unmask, export). */
export const adminReasonSchema = z.object({ reason: z.string().trim().min(10).max(500) });
export type AdminReasonBody = z.infer<typeof adminReasonSchema>;

export const amlDecisionSchema = z.object({
  status: z.enum(['ESCALATED', 'DISMISSED', 'REPORTED']),
  reason: z.string().trim().min(10).max(1000),
});
export type AmlDecisionBody = z.infer<typeof amlDecisionSchema>;

export const reconRunSchema = z.object({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
});
export type ReconRunBody = z.infer<typeof reconRunSchema>;

/** `PUT /v1/me/push-token`: the device's push token (Expo or FCM). */
export const pushTokenSchema = z.object({
  token: z.string().trim().min(10).max(4096).regex(/^\S+$/, 'no whitespace'),
});
export type PushTokenBody = z.infer<typeof pushTokenSchema>;

/** `POST /v1/client-errors`: an app crash or unhandled error (scrubbed again on the server). */
export const clientErrorSchema = z.object({
  message: z.string().trim().min(1).max(1000),
  stack: z.string().max(8000).optional(),
  fatal: z.boolean().default(false),
  appVersion: z.string().trim().max(40),
  platform: z.enum(['android', 'ios', 'web']),
  osVersion: z.string().trim().max(40).optional(),
  route: z.string().trim().max(200).optional(),
  installId: z.string().trim().max(100).optional(),
  occurredAt: z.iso.datetime().optional(),
});
export type ClientErrorBody = z.infer<typeof clientErrorSchema>;
