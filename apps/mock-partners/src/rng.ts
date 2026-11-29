import { randomBytes } from 'node:crypto';

/** Small deterministic PRNG (mulberry32) so scenario choices are reproducible from a seed. */
export class Rng {
  private state: number;

  constructor(seed: number) {
    this.state = seed >>> 0;
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  }

  chance(p: number): boolean {
    return this.next() < p;
  }

  pick<T>(items: readonly T[]): T {
    return items[Math.floor(this.next() * items.length)] as T;
  }

  /**
   * Partner reference ids are random (not seeded): real partners never reuse references, and
   * a restarted mock must not hand out ids the platform has already stored.
   */
  id(prefix: string): string {
    return `${prefix}_${randomBytes(8).toString('hex')}`;
  }
}
