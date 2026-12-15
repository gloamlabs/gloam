/**
 * A long read of a vault's logs in parts, for the server's kept copies
 * (lib/leafIndexServer, lib/vaultHistoryServer). Server only.
 *
 * A request gets 60 s. BNB Chain's original vault has about 5 million blocks
 * of history, read 50,000 at a time with a pruned-logs check on each empty
 * read: one walk from its deploy block took longer than that, so it was cut off
 * with nothing kept, the next request started from the deploy block again, and
 * every browser walked the history itself through the RPC proxy instead
 * (13 December 2026). Here a walk keeps where it got to after each part and
 * stops at a deadline; the next call carries on from there.
 */

/**
 * The servers' pace: a refresh reads the chain for at most `budgetMs`, then
 * keeps where it got to and stops (the routes have 60 s); a kept part is
 * `partReads` of the chain's log reads; a request waits at most `staleWaitMs`
 * on the refresh of an old copy before it gets that copy. Changed only by the
 * self-test.
 */
export const WALK_PACE = { budgetMs: 35_000, partReads: 8n, staleWaitMs: 4_000 };

/** `p`'s value, or null if it takes longer than `ms`. */
export function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** The walk stopped at its deadline with blocks left; what it read is kept for the next call. */
export class WalkUnfinishedError extends Error {
  readonly reached: bigint;
  readonly target: bigint;
  constructor(reached: bigint, target: bigint) {
    super(`read to block ${reached} of ${target}; the next call carries on from there`);
    this.name = "WalkUnfinishedError";
    this.reached = reached;
    this.target = target;
  }
}

/** What a walk has read: every log up to and including `toBlock`. */
export type WalkProgress<D> = { toBlock: bigint; data: D };

export type WalkInParts<D> = {
  /** Where the walk starts: `toBlock` is the last block already in `data`. */
  start: WalkProgress<D>;
  /** The last block to read. */
  to: bigint;
  /** Blocks per part. */
  partBlocks: bigint;
  /** No part starts after this time (ms since epoch). */
  deadline: number;
  /** Progress is kept only up to this block, out of a reorg's reach. */
  keepBelow: bigint;
  /** Read the logs of [from, to]. */
  read: (from: bigint, to: bigint) => Promise<D>;
  /** What was read before, with a part read from `from` on (replacing anything from `from` on). */
  add: (before: D, from: bigint, part: D) => D;
  /** Keep the progress for the next call. A failure here only costs that call a longer walk. */
  keep: (p: WalkProgress<D>) => Promise<void>;
  now?: () => number;
};

/**
 * Read from `start` to `to`, a part at a time, keeping the progress after each
 * part but the last. Returns everything read; throws WalkUnfinishedError, with
 * the progress kept, once `deadline` passes with blocks left.
 */
export async function walkInParts<D>(o: WalkInParts<D>): Promise<D> {
  const now = o.now ?? Date.now;
  if (o.partBlocks < 1n) throw new Error("walkInParts: a part must be at least one block");
  let at = o.start;
  while (at.toBlock < o.to) {
    if (now() >= o.deadline) throw new WalkUnfinishedError(at.toBlock, o.to);
    const from = at.toBlock + 1n;
    const end = from + o.partBlocks - 1n < o.to ? from + o.partBlocks - 1n : o.to;
    at = { toBlock: end, data: o.add(at.data, from, await o.read(from, end)) };
    if (end < o.to && end <= o.keepBelow) await o.keep(at).catch(() => undefined);
  }
  return at.data;
}
