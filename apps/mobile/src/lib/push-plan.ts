/**
 * Whether and how to set up push notifications on this install. Pure, so it is unit-tested;
 * `push.ts` gathers the inputs from the device. Informational messages go by push when this
 * succeeds; otherwise the platform keeps sending SMS (DECISIONS #109).
 */
export type PushPlan =
  | { action: 'register'; projectId: string }
  | { action: 'ask-permission' }
  | { action: 'skip'; reason: 'not-a-device' | 'denied' | 'no-project-id' | 'already-asked' };

export function pushPlan(input: {
  isDevice: boolean;
  permission: 'granted' | 'denied' | 'undetermined';
  canAskAgain: boolean;
  /** We ask once per install; the user can still enable notifications in system settings. */
  askedBefore: boolean;
  projectId: string | undefined;
}): PushPlan {
  if (!input.isDevice) return { action: 'skip', reason: 'not-a-device' };
  if (!input.projectId) return { action: 'skip', reason: 'no-project-id' };
  if (input.permission === 'granted') return { action: 'register', projectId: input.projectId };
  if (input.permission === 'denied' && !input.canAskAgain)
    return { action: 'skip', reason: 'denied' };
  if (input.askedBefore) return { action: 'skip', reason: 'already-asked' };
  return { action: 'ask-permission' };
}
