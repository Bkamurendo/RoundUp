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
