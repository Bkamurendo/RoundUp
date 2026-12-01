/**
 * Where a signed-in user should be, given their profile. Onboarding is a strict sequence
 * (PRD §1–2): PIN → consents → KYC → link a source → home. Pure and unit-tested.
 */
export interface MeLike {
  hasPin: boolean;
  requiredConsentsAccepted: boolean;
  kycTier: number;
}

export interface KycLike {
  latestCase: { status: string } | null;
}

export type Step =
  | '/onboarding/pin'
  | '/onboarding/consents'
  | '/onboarding/kyc'
  | '/onboarding/kyc-pending'
  | '/onboarding/link'
  | '/(tabs)/home';

export function nextStep(me: MeLike, kyc: KycLike, activeSources: number, minInvestTier = 1): Step {
  if (!me.hasPin) return '/onboarding/pin';
  if (!me.requiredConsentsAccepted) return '/onboarding/consents';
  if (me.kycTier < minInvestTier) {
    const status = kyc.latestCase?.status;
    // A submitted case is being checked; one in manual review waits for ops. Anything else
    // (none yet, rejected, provider unavailable) → submit (again).
    return status === 'SUBMITTED' || status === 'NEEDS_REVIEW'
      ? '/onboarding/kyc-pending'
      : '/onboarding/kyc';
  }
  if (activeSources === 0) return '/onboarding/link';
  return '/(tabs)/home';
}
