/**
 * When a Solana slot happened, worked out in this browser.
 *
 * A private account's history (lib/solanaRings/activity) says which slot each
 * move landed in, not when. Asking for that slot's time (getBlockTime, or
 * getTransaction for a signature) would tell Gloam's node proxy which
 * transactions are this browser's, so the time is read off a clock instead:
 * points (slot, time) read from Solana when this was written, and the current
 * slots this browser saw itself (getSlot, which says nothing about whose
 * transactions are whose), with a straight line between the two points around
 * a slot. Slots ran 0.213 to 0.217 s apart week to week (November to December
 * 2026), so a time between two near points is off by minutes at most; past that
 * slotWhen says the day alone.
 *
 * The phone app keeps the same clock (its src/money/chains/solanaClock). Pure
 * but for the storage and the one read, checked by scripts/selftest-solana-activity.mts.
 */
import { RINGS_PROXY_PATHS } from "./config";

/** A slot and when it was (ms). */
export type SlotPoint = readonly [slot: number, ms: number];
/** A slot's time, and whether it is known to minutes (else say the day alone). */
export type SlotWhen = { at: number; exact: boolean };

/** Read from Solana mainnet (getBlockTime) on 21 December 2026, about every four days back to 2 November. */
export const BUILT_POINTS: readonly SlotPoint[] = [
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

/** Where the points this browser saw are kept (no secret: when a slot was is public). */
export const SLOT_CLOCK_KEY = "gloam.solana-clock.v1";
export const KEEP_POINTS = 600;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** A point this close to one already kept adds nothing. */
export const SPACING_MS = 10 * 60_000;
/** Past two days, one point per six hours is plenty. */
const RECENT_MS = 2 * DAY;
const OLD_SPACING_MS = 6 * HOUR;
/** A rate past a day of slots, for a slot outside the points. */
const RATE_SPAN_MS = DAY;
/** Seconds a slot can take: a reading outside this means the browser's own clock is wrong. */
const RATE_MIN = 0.05;
const RATE_MAX = 1;
/** Known to minutes: between points no further apart than this, or this near past the last. */
const NEAR_GAP_MS = 9 * DAY;
const NEAR_END_MS = HOUR;

const okPoint = (p: unknown): p is SlotPoint =>
  Array.isArray(p) && p.length === 2 && Number.isSafeInteger(p[0]) && p[0] > 0 && Number.isSafeInteger(p[1]) && p[1] > 0;
const bySlot = (a: SlotPoint, b: SlotPoint) => a[0] - b[0];

function allPoints(seen: readonly SlotPoint[]): SlotPoint[] {
  const known = new Set(BUILT_POINTS.map((p) => p[0]));
  return [...BUILT_POINTS, ...seen.filter((p) => okPoint(p) && !known.has(p[0]))].sort(bySlot);
}

/** ms per slot between the point at `i` and one at least a day from it, toward `step`. */
function rateFrom(pts: readonly SlotPoint[], i: number, step: -1 | 1): number {
  const a = pts[i]!;
  let j = i + step;
  while (j > 0 && j < pts.length - 1 && Math.abs(pts[j]![1] - a[1]) < RATE_SPAN_MS) j += step;
  const b = pts[Math.max(0, Math.min(pts.length - 1, j))]!;
  return (a[1] - b[1]) / (a[0] - b[0]);
}

/** When `slot` happened, from the points above and the ones this browser saw. */
export function slotWhen(slot: number, seen: readonly SlotPoint[] = []): SlotWhen {
  const pts = allPoints(seen);
  const last = pts.length - 1;
  if (slot >= pts[last]![0]) {
    const past = (slot - pts[last]![0]) * rateFrom(pts, last, -1);
    return { at: Math.round(pts[last]![1] + past), exact: past <= NEAR_END_MS };
  }
  if (slot <= pts[0]![0]) {
    const before = (slot - pts[0]![0]) * rateFrom(pts, 0, 1);
    return { at: Math.round(pts[0]![1] + before), exact: -before <= NEAR_END_MS };
  }
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid]![0] <= slot) lo = mid;
    else hi = mid;
  }
  const [s0, t0] = pts[lo]!;
  const [s1, t1] = pts[hi]!;
  return { at: Math.round(t0 + ((slot - s0) * (t1 - t0)) / (s1 - s0)), exact: t1 - t0 <= NEAR_GAP_MS };
}

/**
 * The kept points with one more this browser saw. One that doesn't fit the
 * points above (the browser's clock is wrong) is not kept; kept points it
 * contradicts (time running back as slots go on) go, the newest reading
 * winning. Close points are one; old ones are thinned.
 */
export function withPoint(list: readonly SlotPoint[], p: SlotPoint, now: number): SlotPoint[] {
  const kept = list.filter(okPoint);
  if (!okPoint(p)) return kept;
  const anchor = BUILT_POINTS[BUILT_POINTS.length - 1]!;
  if (p[0] !== anchor[0]) {
    const perSlot = (p[1] - anchor[1]) / 1000 / (p[0] - anchor[0]);
    if (!(perSlot >= RATE_MIN && perSlot <= RATE_MAX)) return kept;
  }
  const fits = kept.filter((q) => (q[0] < p[0] ? q[1] < p[1] : q[0] > p[0] ? q[1] > p[1] : false));
  if (fits.some((q) => Math.abs(q[1] - p[1]) < SPACING_MS)) return fits.sort(bySlot);
  const out: SlotPoint[] = [];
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
export function parsePoints(text: string | null): SlotPoint[] {
  if (!text) return [];
  try {
    const v = JSON.parse(text) as unknown;
    return Array.isArray(v) ? v.filter(okPoint).sort(bySlot).slice(-KEEP_POINTS) : [];
  } catch {
    return [];
  }
}

type PointStorage = Pick<Storage, "getItem" | "setItem">;
const browserStore = (): PointStorage | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

/** The clock over this browser's kept points: a slot's time, and `tick`, which sees the current slot when the last point has aged. */
export function slotClock(opts: { storage?: PointStorage | null; now?: () => number; read?: () => Promise<number | null> } = {}) {
  const storage = opts.storage === undefined ? browserStore() : opts.storage;
  const now = opts.now ?? Date.now;
  const read = opts.read ?? currentSlot;
  let points: SlotPoint[] = [];
  try {
    points = parsePoints(storage?.getItem(SLOT_CLOCK_KEY) ?? null);
  } catch {
    /* storage off: the points above still tell the time */
  }
  return {
    /** Never later than now: past the last point the rate is a guess. */
    when: (slot: bigint | number): SlotWhen => {
      const w = slotWhen(Number(slot), points);
      return { ...w, at: Math.min(w.at, now()) };
    },
    /** True when a new point was kept (the times shown may now be closer). Never throws. */
    tick: async (): Promise<boolean> => {
      if (points.some((p) => Math.abs(now() - p[1]) < SPACING_MS)) return false;
      const slot = await read().catch(() => null);
      if (slot === null) return false;
      const at = now();
      const next = withPoint(points, [slot, at], at);
      if (!next.some((p) => p[0] === slot)) return false;
      points = next;
      try {
        storage?.setItem(SLOT_CLOCK_KEY, JSON.stringify(points));
      } catch {
        /* kept for this visit only */
      }
      return true;
    },
  };
}

/** Solana's current slot through Gloam's proxy, or null. It names no transaction and no account. */
async function currentSlot(): Promise<number | null> {
  const res = await fetch(RINGS_PROXY_PATHS.rpc, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getSlot", params: [{ commitment: "confirmed" }] }),
    signal: AbortSignal.timeout(8_000),
  });
  if (!res.ok) return null;
  const slot = ((await res.json()) as { result?: unknown } | null)?.result;
  return typeof slot === "number" && Number.isSafeInteger(slot) && slot > 0 ? slot : null;
}
