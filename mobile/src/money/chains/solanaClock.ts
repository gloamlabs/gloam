/**
 * When a Solana slot happened, worked out on this phone.
 *
 * A Solana account's private history (./history) says which slot each move
 * landed in, not when. Asking a node for that slot's time (getBlockTime, or
 * getTransaction for the signature) would tell Gloam's node proxy which
 * transactions are this phone's, so the time is read off a slot clock instead:
 * points (slot, time) read from Solana when this build was made, and points
 * this phone saw itself (the network's current slot, which says nothing about
 * whose transactions are whose), with a straight line between the two points
 * around a slot. Slots ran 0.213 to 0.217 s apart week to week (November to
 * December 2026), so a time between two nearby points is off by minutes at
 * most. Pure rules, checked by scripts/selftest-solana-clock.mts.
 */

/** A slot and when it was (ms). */
export type ClockPoint = readonly [slot: number, ms: number];

/** Read from Solana mainnet (getBlockTime) on 21 December 2026, about every four days back to 2 November. */
export const BUILT_POINTS: readonly ClockPoint[] = [
  [464528155, 1793629543000],
  [466028155, 1793950710000],
  [467528155, 1794272515000],
  [469028155, 1794594819000],
  [470528155, 1794917295000],
  [472028155, 1795240288000],
  [473528155, 1795562794000],
  [475028155, 1795884911000],
  [476528155, 1796205849000],
  [478028155, 1796527342000],
  [479528155, 1796847479000],
  [481028155, 1797169259000],
  [482528155, 1797493909000],
  [484028155, 1797818733000],
];

/** Where the points this phone saw are kept (no secret: when a slot was is public). */
export const CLOCK_STORAGE_KEY = 'gloam.solana-clock.v1';

/** Points kept at most. */
export const KEEP_POINTS = 600;
/** A point this close (in time) to one already kept adds nothing. */
const SPACING_MS = 10 * 60_000;
/** Past two days, one point per six hours is plenty. */
const RECENT_MS = 2 * 86_400_000;
const OLD_SPACING_MS = 6 * 3_600_000;
/** A rate past a day of slots, for a slot past the last point or before the first. */
const RATE_SPAN_MS = 86_400_000;
/** Seconds per slot a phone's reading may imply against the build's points: outside it, the phone's clock is wrong. */
const RATE_MIN = 0.05;
const RATE_MAX = 1;

const okPoint = (p: unknown): p is ClockPoint =>
  Array.isArray(p) && p.length === 2 && Number.isSafeInteger(p[0]) && p[0] > 0 && Number.isSafeInteger(p[1]) && p[1] > 0;

const bySlot = (a: ClockPoint, b: ClockPoint) => a[0] - b[0];

/** The build's points and the phone's, by slot, a slot the build has keeping the build's time. */
function allPoints(seen: readonly ClockPoint[]): ClockPoint[] {
  const built = new Set(BUILT_POINTS.map((p) => p[0]));
  return [...BUILT_POINTS, ...seen.filter((p) => okPoint(p) && !built.has(p[0]))].sort(bySlot);
}

/** ms per slot between `a` and the point at least a day of slots from it, toward `step` (-1 back, 1 on). */
function rateFrom(pts: readonly ClockPoint[], i: number, step: -1 | 1): number {
  const a = pts[i]!;
  let j = i + step;
  while (j > 0 && j < pts.length - 1 && Math.abs(pts[j]![1] - a[1]) < RATE_SPAN_MS) j += step;
  const b = pts[Math.max(0, Math.min(pts.length - 1, j))]!;
  return (a[1] - b[1]) / (a[0] - b[0]);
}

/** When `slot` happened (ms), from the build's points and the ones this phone saw. */
export function slotTime(slot: number, seen: readonly ClockPoint[] = []): number {
  const pts = allPoints(seen);
  const last = pts.length - 1;
  if (slot >= pts[last]![0]) return Math.round(pts[last]![1] + (slot - pts[last]![0]) * rateFrom(pts, last, -1));
  if (slot <= pts[0]![0]) return Math.round(pts[0]![1] + (slot - pts[0]![0]) * rateFrom(pts, 0, 1));
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid]![0] <= slot) lo = mid;
    else hi = mid;
  }
  const [s0, t0] = pts[lo]!;
  const [s1, t1] = pts[hi]!;
  return Math.round(t0 + ((slot - s0) * (t1 - t0)) / (s1 - s0));
}

/**
 * The kept points with one more this phone saw (`now`: the time, for thinning).
 * A point that doesn't fit the build's points (the phone's clock is wrong) is
 * not kept; kept points it contradicts (time running back as slots go on) go,
 * the newest reading winning. Close points are one; old ones are thinned.
 */
export function withPoint(list: readonly ClockPoint[], p: ClockPoint, now: number): ClockPoint[] {
  const kept = list.filter(okPoint);
  if (!okPoint(p)) return kept;
  const anchor = BUILT_POINTS[BUILT_POINTS.length - 1]!;
  if (p[0] !== anchor[0]) {
    const secsPerSlot = (p[1] - anchor[1]) / 1000 / (p[0] - anchor[0]);
    if (!(secsPerSlot >= RATE_MIN && secsPerSlot <= RATE_MAX)) return kept;
  }
  const fits = kept.filter((q) => (q[0] < p[0] ? q[1] < p[1] : q[0] > p[0] ? q[1] > p[1] : false));
  if (fits.some((q) => Math.abs(q[1] - p[1]) < SPACING_MS)) return fits.sort(bySlot);
  const out: ClockPoint[] = [];
  const buckets = new Set<number>();
  for (const q of [...fits, p].sort(bySlot)) {
    if (now - q[1] > RECENT_MS) {
      const b = Math.floor(q[1] / OLD_SPACING_MS);
      if (buckets.has(b)) continue;
      buckets.add(b);
    }
    out.push(q);
  }
  return out.slice(-KEEP_POINTS);
}

/** Kept points from storage; anything else reads as none. */
export function parsePoints(text: string | null): ClockPoint[] {
  if (!text) return [];
  try {
    const v = JSON.parse(text) as unknown;
    return Array.isArray(v) ? v.filter(okPoint).sort(bySlot).slice(-KEEP_POINTS) : [];
  } catch {
    return [];
  }
}
