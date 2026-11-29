/** Parse durations like "15m", "30d", "90s", "12h" into seconds. */
export function durationToSeconds(value: string): number {
  const m = /^(\d+)\s*([smhd])$/.exec(value.trim());
  if (!m) throw new Error(`invalid duration "${value}" (use e.g. 15m, 30d)`);
  const n = Number(m[1]);
  const unit = { s: 1, m: 60, h: 3600, d: 86_400 }[m[2] as 's' | 'm' | 'h' | 'd'];
  return n * unit;
}
