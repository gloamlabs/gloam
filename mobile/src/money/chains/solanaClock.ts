/**
 * When a Solana slot happened, worked out on this phone (./blockClock): the
 * points Solana gave when this build was made, and the current slots this
 * phone read itself. Never a slot's time asked of a node (getBlockTime, or
 * getTransaction for a signature), which would tell Gloam's node proxy which
 * transactions are this phone's. Slots ran 0.213 to 0.217 s apart week to
 * week (November to December 2026), so a time between two nearby points is off
 * by minutes at most. Checked by scripts/selftest-solana-clock.mts.
 */
import { blockClock, type ClockPoint } from './blockClock';

export { KEEP_POINTS, type ClockPoint } from './blockClock';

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

/** A phone's reading implying under 0.05 s or over 1 s a slot means its own clock is wrong. */
const clock = blockClock(BUILT_POINTS, [0.05, 1]);

/** When `slot` happened (ms), from the build's points and the ones this phone saw. */
export const slotTime = (slot: number, seen: readonly ClockPoint[] = []): number => clock.time(slot, seen);
/** The kept points with one more this phone saw (`now`: the time, for thinning). */
export const withPoint = (list: readonly ClockPoint[], p: ClockPoint, now: number): ClockPoint[] => clock.withPoint(list, p, now);
/** Kept points from storage; anything else reads as none. */
export const parsePoints = (text: string | null): ClockPoint[] => clock.parse(text);
