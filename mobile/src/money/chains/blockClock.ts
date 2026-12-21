/**
 * When a block (a Solana slot, a Starknet block) happened, worked out on this
 * phone.
 *
 * A private account's history (./history) says which block each move landed
 * in, not when. Asking a node for that block's time would tell Gloam's node
 * proxy which blocks hold this phone's transactions, so the time is read off a
 * clock instead: points (block, time) read from the network when the build was
 * made, and points this phone saw itself (the network's current block, which
 * says nothing about whose transactions are whose), with a straight line
 * between the two points around a block. Pure rules, checked by
 * scripts/selftest-solana-clock.mts and scripts/selftest-starknet-history.mts.
 */

/** A block and when it was (ms). */
export type ClockPoint = readonly [block: number, ms: number];

/** Points kept at most. */
export const KEEP_POINTS = 600;
/** A point this close (in time) to one already kept adds nothing. */
const SPACING_MS = 10 * 60_000;
/** Past two days, one point per six hours is plenty. */
const RECENT_MS = 2 * 86_400_000;
const OLD_SPACING_MS = 6 * 3_600_000;
/** A rate past a day of blocks, for a block past the last point or before the first. */
const RATE_SPAN_MS = 86_400_000;

export type BlockClock = {
  /** The build's points. */
  readonly built: readonly ClockPoint[];
  /** When `block` happened (ms), from the build's points and the ones this phone saw. */
  time(block: number, seen?: readonly ClockPoint[]): number;
  /** The kept points with one more this phone saw (`now`: the time, for thinning). */
  withPoint(list: readonly ClockPoint[], p: ClockPoint, now: number): ClockPoint[];
  /** Kept points from storage; anything else reads as none. */
  parse(text: string | null): ClockPoint[];
};

const okPoint = (p: unknown): p is ClockPoint =>
  Array.isArray(p) && p.length === 2 && Number.isSafeInteger(p[0]) && p[0] > 0 && Number.isSafeInteger(p[1]) && p[1] > 0;

const byBlock = (a: ClockPoint, b: ClockPoint) => a[0] - b[0];

/**
 * A clock from the build's points (by block, at least two). `secondsPerBlock`:
 * what a phone's reading may imply against the build's last point; outside
 * it, the phone's own clock is wrong and the reading isn't kept.
 */
export function blockClock(built: readonly ClockPoint[], secondsPerBlock: readonly [min: number, max: number]): BlockClock {
  if (built.length < 2 || !built.every(okPoint)) throw new Error('A block clock needs two points or more.');
  const BUILT = [...built].sort(byBlock);
  const [RATE_MIN, RATE_MAX] = secondsPerBlock;

  /** The build's points and the phone's, by block, a block the build has keeping the build's time. */
  function allPoints(seen: readonly ClockPoint[]): ClockPoint[] {
    const known = new Set(BUILT.map((p) => p[0]));
    return [...BUILT, ...seen.filter((p) => okPoint(p) && !known.has(p[0]))].sort(byBlock);
  }

  /** ms per block between `a` and the point at least a day of blocks from it, toward `step` (-1 back, 1 on). */
  function rateFrom(pts: readonly ClockPoint[], i: number, step: -1 | 1): number {
    const a = pts[i]!;
    let j = i + step;
    while (j > 0 && j < pts.length - 1 && Math.abs(pts[j]![1] - a[1]) < RATE_SPAN_MS) j += step;
    const b = pts[Math.max(0, Math.min(pts.length - 1, j))]!;
    return (a[1] - b[1]) / (a[0] - b[0]);
  }

  function time(block: number, seen: readonly ClockPoint[] = []): number {
    const pts = allPoints(seen);
    const last = pts.length - 1;
    if (block >= pts[last]![0]) return Math.round(pts[last]![1] + (block - pts[last]![0]) * rateFrom(pts, last, -1));
    if (block <= pts[0]![0]) return Math.round(pts[0]![1] + (block - pts[0]![0]) * rateFrom(pts, 0, 1));
    let lo = 0;
    let hi = last;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (pts[mid]![0] <= block) lo = mid;
      else hi = mid;
    }
    const [b0, t0] = pts[lo]!;
    const [b1, t1] = pts[hi]!;
    return Math.round(t0 + ((block - b0) * (t1 - t0)) / (b1 - b0));
  }

  /**
   * A point that doesn't fit the build's points (the phone's clock is wrong) is
   * not kept; kept points it contradicts (time running back as blocks go on)
   * go, the newest reading winning. Close points are one; old ones are thinned.
   */
  function withPoint(list: readonly ClockPoint[], p: ClockPoint, now: number): ClockPoint[] {
    const kept = list.filter(okPoint);
    if (!okPoint(p)) return kept;
    const anchor = BUILT[BUILT.length - 1]!;
    if (p[0] !== anchor[0]) {
      const perBlock = (p[1] - anchor[1]) / 1000 / (p[0] - anchor[0]);
      if (!(perBlock >= RATE_MIN && perBlock <= RATE_MAX)) return kept;
    }
    const fits = kept.filter((q) => (q[0] < p[0] ? q[1] < p[1] : q[0] > p[0] ? q[1] > p[1] : false));
    if (fits.some((q) => Math.abs(q[1] - p[1]) < SPACING_MS)) return fits.sort(byBlock);
    const out: ClockPoint[] = [];
    const buckets = new Set<number>();
    for (const q of [...fits, p].sort(byBlock)) {
      if (now - q[1] > RECENT_MS) {
        const b = Math.floor(q[1] / OLD_SPACING_MS);
        if (buckets.has(b)) continue;
        buckets.add(b);
      }
      out.push(q);
    }
    return out.slice(-KEEP_POINTS);
  }

  function parse(text: string | null): ClockPoint[] {
    if (!text) return [];
    try {
      const v = JSON.parse(text) as unknown;
      return Array.isArray(v) ? v.filter(okPoint).sort(byBlock).slice(-KEEP_POINTS) : [];
    } catch {
      return [];
    }
  }

  return { built: BUILT, time, withPoint, parse };
}
