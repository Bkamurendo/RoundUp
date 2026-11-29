/** Brand name is configurable (OPEN-QUESTION: Q10) — never hard-coded. */
export function appName(env: Record<string, string | undefined> = process.env): string {
  return env.APP_NAME?.trim() || 'Round-up platform';
}
