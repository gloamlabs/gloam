/**
 * When a block landed, worked out on the phone. Asking a node for the time of the
 * block a private payment landed in would tell it which payment was yours, so the
 * phone reads the times of a fixed grid of blocks instead, the same ones for
 * everyone, and places a block between its two neighbours. Good to within minutes
 * on chains that keep an even pace. A block's time never changes, so each grid
 * block is read once and kept.
 */
import { createPublicClient, fallback, http, type PublicClient } from 'viem';

import type { MoneyNetwork } from './config';
import { asyncStorage, type BlobStore } from './vault/notes';

/** At most this many grid blocks from the first payment board to the head (days apart). */
const MARKS = 32n;
const SLOT = 'gloam.block-times.v1';

let store: BlobStore | null = null;
/** `${chainId}:${block}` -> seconds */
let kept: Promise<Map<string, number>> | null = null;

function times(): Promise<Map<string, number>> {
  kept ??= (async () => {
    try {
      const j = JSON.parse((await (store ??= asyncStorage()).get(SLOT)) ?? '{}') as Record<string, unknown>;
      return new Map(Object.entries(j).filter((e): e is [string, number] => /^\d+:\d+$/.test(e[0]) && Number.isSafeInteger(e[1]) && (e[1] as number) > 0));
    } catch {
      return new Map<string, number>();
    }
  })();
  return kept;
}

const readers = new Map<string, PublicClient>();

/** The grid's blocks for a network with its chain at `head`: multiples of a power of two, so a longer chain only drops some. */
export function gridOf(net: MoneyNetwork, head: bigint): bigint[] {
  const first = net.memo && net.memo.deployBlock < net.deployBlock ? net.memo.deployBlock : net.deployBlock;
  let step = 1n;
  while ((head - first) / step > MARKS) step *= 2n;
  const out: bigint[] = [];
  for (let b = (first / step) * step; b <= head; b += step) out.push(b);
  return out;
}

/**
 * Times (ms) for blocks up to `head`, which is taken as now. The grid is read here,
 * before anyone knows which block is wanted. Null for a block it can't place.
 */
export async function blockClock(net: MoneyNetwork, head: bigint): Promise<(block: bigint) => number | null> {
  const now = Date.now();
  const at = await times();
  const key = (b: bigint) => `${net.chainId}:${b}`;
  const missing = gridOf(net, head).filter((b) => !at.has(key(b)));
  if (missing.length) {
    const url = net.rpc.join();
    let c = readers.get(url);
    if (!c) {
      // One request for the whole grid.
      c = createPublicClient({ transport: fallback(net.rpc.map((u) => http(u, { timeout: 15_000, retryCount: 1, batch: { batchSize: 40, wait: 5 } }))) }) as PublicClient;
      readers.set(url, c);
    }
    const got = await Promise.allSettled(missing.map((blockNumber) => c.getBlock({ blockNumber })));
    got.forEach((g, i) => g.status === 'fulfilled' && at.set(key(missing[i]!), Number(g.value.timestamp)));
    if (got.some((g) => g.status === 'fulfilled')) {
      try {
        await (store ??= asyncStorage()).set(SLOT, JSON.stringify(Object.fromEntries(at)));
      } catch {
        // Storage off: read again next run.
      }
    }
  }
  const marks: [bigint, number][] = gridOf(net, head).flatMap((b) => (at.has(key(b)) ? [[b, at.get(key(b))! * 1000] as [bigint, number]] : []));
  if (!marks.length || marks[marks.length - 1]![0] < head) marks.push([head, now]);
  return (block) => {
    if (marks.length < 2) return null;
    let i = marks.findIndex(([b]) => b >= block);
    if (i < 0) i = marks.length - 1;
    if (i === 0) i = 1;
    const [a, ta] = marks[i - 1]!;
    const [b, tb] = marks[i]!;
    return Math.min(now, Math.round(ta + ((tb - ta) * Number(block - a)) / Number(b - a)));
  };
}

/** For the self-tests: another store and nothing remembered. */
export function resetBlockClock(s?: BlobStore) {
  kept = null;
  readers.clear();
  if (s) store = s;
}
