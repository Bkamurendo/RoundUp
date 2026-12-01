/**
 * Push notification text for informational messages. Push text shows on the lock screen, so it
 * never includes amounts, balances or account numbers: it says what happened and asks the user
 * to open the app (DECISIONS #109). Security messages (OTP, new device, PIN lock, account
 * closed) are SMS only and have no push text.
 */
export const PUSH_TEMPLATES = [
  'SWEEP_INVESTED',
  'DEBIT_FAILED',
  'KYC_RESULT',
  'WITHDRAWAL_PAID',
  'WITHDRAWAL_FAILED',
] as const;
export type PushTemplate = (typeof PUSH_TEMPLATES)[number];

export const isPushTemplate = (t: string): t is PushTemplate =>
  (PUSH_TEMPLATES as readonly string[]).includes(t);

export function pushText(
  template: PushTemplate,
  vars: Readonly<Record<string, string>> = {},
): { title: string; body: string } {
  switch (template) {
    case 'SWEEP_INVESTED':
      return {
        title: 'Round-ups invested',
        body: "This week's round-ups are in the fund. Open the app to see your balance.",
      };
    case 'DEBIT_FAILED':
      return {
        title: "We couldn't collect your round-ups",
        body:
          vars.next === 'RETRY_TOMORROW'
            ? "We'll try again tomorrow. Open the app for details."
            : "They'll be included in next week's investment. Open the app for details.",
      };
    case 'KYC_RESULT':
      return vars.status === 'APPROVED'
        ? { title: "You're verified", body: 'You can now link your wallet and start investing.' }
        : {
            title: 'Verification update',
            body: 'There is an update on your identity check. Open the app for details.',
          };
    case 'WITHDRAWAL_PAID':
      return { title: 'Withdrawal paid', body: 'Your withdrawal has been paid to your wallet.' };
    case 'WITHDRAWAL_FAILED':
      return {
        title: 'Withdrawal problem',
        body: "We couldn't complete your withdrawal. Open the app for details.",
      };
  }
}
