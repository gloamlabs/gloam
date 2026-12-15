/**
 * Server side of /api/vault-leaves: keeps each live network's leaf list
 * (lib/leafIndex) current so a browser can load it in one request instead of
 * walking the chain itself. Server only.
 *
 * - The first read walks the pool's history once; after that each refresh only
 *   reads the blocks since, re-reading a short overlap in case of a reorg. A
 *   walk too long for one request (BNB Chain's original vault) is read in
 *   parts over several calls (lib/walkInParts), keeping where it got to; until
 *   it is done the route answers 503.
 * - Kept in memory, and in Upstash Redis (lib/tractionStore) so a cold
 *   serverless instance starts from the last copy instead of the deploy block.
 * - Answers from the kept copy straight away and refreshes it in the
 *   background (single-flight, at most once per FRESH_MS per network). A copy
 *   older than STALE_OK_MS makes a request wait for the chain at most
 *   WALK_PACE.staleWaitMs (lib/walkInParts) before it gets that copy (the
 *   browser gives up on this list after 6 s), and only no copy at all makes it
 *   wait for the whole read. The browser reads anything after the copy's
 *   toBlock itself, so a slightly old copy costs it nothing but a slightly
 *   wider read.
 * - Self-checks before serving: every deposit's own leafIndex must match its
 *   position, and the count must match the pool's nextIndex() at the block
 *   read. On a mismatch the whole history is read again once.
 *
 * Browsers never trust this list on its own: they rebuild the tree and check
 * the root against the pool on chain, and walk the chain themselves if it does
 * not match (lib/treeSync). Nothing a browser sends here identifies a user or a
 * note; the list is the same public data for everyone.
 */

import { createPublicClient, parseAbi, type PublicClient } from "viem";
import { getNetwork, isNetworkWritable, type GloamNetwork, type NetworkKey } from "./networks";
import { oldVaultNetwork } from "./pqVaults";
import { cacheGetJson, cacheSetJson } from "./tractionStore";
import {
  leafCountOf,
  numberInserts,
  parseLeafSnapshot,
  replaceFrom,
  walkInserts,
  walkTuning,
  type LeafSnapshot,
  type RawInsert,
} from "./leafIndex";
import { WALK_PACE, walkInParts, within, type WalkProgress } from "./walkInParts";
import { assertServerRpc, serverTransport } from "@/lib/serverRpc";

const FRESH_MS = 2_000;
/**
 * Serve a kept copy at most this old without waiting for a refresh. Browsers
 * check a copy against the pool's root at its toBlock, and Robinhood's public
 * RPC keeps only about ten minutes of past state, so keep this well under that.
 */
const STALE_OK_MS = 5 * 60_000;
const REORG_OVERLAP = 64n;
const REDIS_PREFIX = "gloam:leaves:v1";
const REDIS_TTL_SEC = 30 * 86_400;
/** Redis write at most this often when nothing new was inserted. */
const SAVE_EVERY_MS = 60_000;
/** The shortest gap between two writes of the shared copy; another instance reads at most this far behind and walks the rest. */
const MIN_SAVE_GAP_MS = 15_000;
/** An unfinished walk's progress is kept this long. */
const PROGRESS_TTL_SEC = 86_400;

const POOL_COUNT_ABI = parseAbi(["function nextIndex() view returns (uint256)"]);

type State = {
  toBlock: bigint;
  items: RawInsert[];
  readAt: number;
  savedAt: number;
  savedTip: string;
};

const states = new Map<string, State>();
/** Unfinished walks' progress, by stateId (also in Redis, for the next instance). */
const progress = new Map<string, WalkProgress<RawInsert[]>>();
const inflight = new Map<string, Promise<State>>();
const clients = new Map<number, PublicClient>();

function clientFor(n: GloamNetwork): PublicClient {
  const hit = clients.get(n.chainId);
  if (hit) return hit;
  const c = createPublicClient({
    chain: n.chain,
    ccipRead: false,
    // viem retries 429s, 5xx and timeouts with backoff.
    transport: serverTransport(n, { timeout: 15_000, retryCount: 3, retryDelay: 400 }),
  });
  clients.set(n.chainId, c);
  return c;
}

function stateId(n: GloamNetwork): string {
  return `${n.chainId}:${n.pool!.toLowerCase()}`;
}

/** A fingerprint of the list, to skip Redis writes when nothing changed. */
function tipOf(items: RawInsert[]): string {
  const last = items[items.length - 1];
  return `${items.length}:${last?.bn ?? ""}:${last?.li ?? ""}`;
}

function toSnapshot(n: GloamNetwork, st: Pick<State, "toBlock" | "items" | "readAt">): LeafSnapshot {
  return {
    v: 1,
    chainId: n.chainId,
    pool: n.pool!,
    deployBlock: (n.deployBlock ?? 0n).toString(),
    toBlock: st.toBlock.toString(),
    leafCount: leafCountOf(st.items),
    items: st.items,
    at: st.readAt,
  };
}

async function loadSaved(n: GloamNetwork): Promise<State | null> {
  const raw = await cacheGetJson<unknown>(`${REDIS_PREFIX}:${stateId(n)}`);
  const snap = raw ? parseLeafSnapshot(raw, n.chainId, n.pool!) : null;
  if (!snap) return null;
  return { toBlock: BigInt(snap.toBlock), items: snap.items, readAt: snap.at, savedAt: Date.now(), savedTip: tipOf(snap.items) };
}

const progressKey = (n: GloamNetwork) => `${REDIS_PREFIX}:walk:${stateId(n)}`;

/** Where an unfinished walk of the list got to, here or on another instance. */
async function loadProgress(n: GloamNetwork): Promise<WalkProgress<RawInsert[]> | null> {
  const mem = progress.get(stateId(n));
  if (mem) return mem;
  const raw = await cacheGetJson<unknown>(progressKey(n));
  const snap = raw ? parseLeafSnapshot(raw, n.chainId, n.pool!) : null;
  return snap ? { toBlock: BigInt(snap.toBlock), data: snap.items } : null;
}

async function keepProgress(n: GloamNetwork, p: WalkProgress<RawInsert[]>): Promise<void> {
  // Numbered, as a kept copy is. A gap (a log the node missed) can show only a
  // few parts after the miss, and every walk carried on from here would meet it
  // again: drop what was kept, so the next request reads from the deploy block.
  const items = numberInserts(p.data);
  if (!items) return dropProgress(n);
  progress.set(stateId(n), { toBlock: p.toBlock, data: items });
  await cacheSetJson(progressKey(n), toSnapshot(n, { toBlock: p.toBlock, items, readAt: Date.now() }), PROGRESS_TTL_SEC);
}

async function dropProgress(n: GloamNetwork): Promise<void> {
  progress.delete(stateId(n));
  await cacheSetJson(progressKey(n), null, 1);
}

/** The pool's leaf count at `block`, or null when the node cannot say. */
async function countAt(c: PublicClient, n: GloamNetwork, block: bigint): Promise<number | null> {
  try {
    const v = await c.readContract({ address: n.pool!, abi: POOL_COUNT_ABI, functionName: "nextIndex", blockNumber: block });
    return Number(v);
  } catch {
    return null;
  }
}

/** Numbered list if it adds up: deposits at their own leafIndex, and the pool's count at the block read. */
function checked(items: RawInsert[], count: number | null): RawInsert[] | null {
  const numbered = numberInserts(items);
  if (!numbered) return null;
  return count == null || count === leafCountOf(numbered) ? numbered : null;
}

async function refresh(n: GloamNetwork): Promise<State> {
  const id = stateId(n);
  const deploy = n.deployBlock ?? 0n;
  const prev = states.get(id) ?? (await loadSaved(n));
  const c = clientFor(n);
  const tuning = walkTuning(n.chainId, n.logRange);
  const latest = await c.getBlockNumber({ cacheTime: 0 });
  const deadline = Date.now() + WALK_PACE.budgetMs;

  if (prev && prev.toBlock >= latest) {
    // This RPC node is behind the one that served the last read; nothing new.
    const st = { ...prev, readAt: Date.now() };
    states.set(id, st);
    return st;
  }

  const countP = countAt(c, n, latest);
  const partBlocks = tuning.span * WALK_PACE.partReads;
  const walk = (start: WalkProgress<RawInsert[]>) =>
    walkInParts({
      start,
      to: latest,
      partBlocks,
      deadline,
      keepBelow: latest - REORG_OVERLAP,
      read: (from, to) => walkInserts(c, n.pool!, from, to, tuning),
      add: replaceFrom,
      keep: (p) => keepProgress(n, p),
    });
  // Carry on from the furthest point read: an earlier call's unfinished walk,
  // else the kept copy (re-reading a short overlap in case of a reorg).
  const kept = !prev || latest - prev.toBlock > partBlocks ? await loadProgress(n) : null;
  let items: RawInsert[] | null = null;
  if (kept && kept.toBlock > (prev?.toBlock ?? deploy - 1n) && kept.toBlock < latest) {
    items = checked(await walk(kept), await countP);
  } else if (prev) {
    const from = prev.toBlock - REORG_OVERLAP + 1n > deploy ? prev.toBlock - REORG_OVERLAP + 1n : deploy;
    items = checked(await walk({ toBlock: from - 1n, data: prev.items }), await countP);
  }
  if (!items) {
    // First read, or what was kept no longer adds up: read the whole history.
    if (kept || progress.has(id)) await dropProgress(n);
    items = checked(await walk({ toBlock: deploy - 1n, data: [] }), await countP);
    if (!items) {
      await dropProgress(n);
      throw new Error("vault leaf list does not match the pool");
    }
  }
  if (kept || progress.has(id)) await dropProgress(n);

  const st: State = {
    toBlock: latest,
    items,
    readAt: Date.now(),
    savedAt: prev?.savedAt ?? 0,
    savedTip: prev?.savedTip ?? "",
  };
  const tip = tipOf(items);
  // a busy pool changes its tip every block: write the shared copy at most every MIN_SAVE_GAP_MS
  const sinceSave = Date.now() - st.savedAt;
  if ((tip !== st.savedTip && sinceSave > MIN_SAVE_GAP_MS) || sinceSave > SAVE_EVERY_MS) {
    await cacheSetJson(`${REDIS_PREFIX}:${id}`, toSnapshot(n, st), REDIS_TTL_SEC);
    st.savedAt = Date.now();
    st.savedTip = tip;
  }
  states.set(id, st);
  return st;
}

function refreshOnce(n: GloamNetwork): Promise<State> {
  const id = stateId(n);
  let p = inflight.get(id);
  if (!p) {
    p = refresh(n).finally(() => inflight.delete(id));
    inflight.set(id, p);
  }
  return p;
}

/**
 * The live pool's leaf list for a network (its old vault's with `vault` "old",
 * while the network has one), or null when it has no such pool.
 * A kept copy under STALE_OK_MS old is returned at once; if it is over
 * FRESH_MS old a refresh is handed to `background` (e.g. next/server `after`)
 * so the next caller gets a newer one.
 */
export async function getLeafSnapshot(
  key: NetworkKey,
  background: (task: () => Promise<void>) => void = (task) => void task(),
  vault: "live" | "old" = "live"
): Promise<LeafSnapshot | null> {
  const live = getNetwork(key);
  // "old": the vault a network used before its post-quantum one (lib/pqVaults), while notes move out of it
  const n = vault === "old" ? oldVaultNetwork(live) : live;
  if (!n || !isNetworkWritable(n) || !n.pool) return null;
  // BNB Chain with no GLOAM_RPC_URL_56: no leaf list from its public RPCs (ServerRpcMissingError, a 503)
  assertServerRpc(n);
  const id = stateId(n);
  let st = states.get(id) ?? null;
  if (!st || Date.now() - st.readAt >= STALE_OK_MS) {
    // none here, or an old one: another instance may have kept a newer copy
    const saved = await loadSaved(n);
    if (saved && (!st || saved.readAt > st.readAt)) {
      st = saved;
      const cur = states.get(id);
      if (!cur || cur.readAt < saved.readAt) states.set(id, saved);
    }
  }
  const age = st ? Date.now() - st.readAt : Infinity;
  if (st && age < STALE_OK_MS) {
    if (age >= FRESH_MS && !inflight.has(id)) {
      background(() => refreshOnce(n).then(() => undefined, () => undefined));
    }
    return toSnapshot(n, st);
  }
  const p = refreshOnce(n);
  // no copy at all: wait for the read (a WalkUnfinishedError means come back later)
  if (!st) return toSnapshot(n, await p);
  // an old copy: wait a moment for the refresh, else answer with the copy (the
  // browser reads what came after it) and let the refresh finish after the response
  const old = st;
  const done = await within(p.then((s) => s, () => old), WALK_PACE.staleWaitMs);
  if (done) return toSnapshot(n, done);
  background(() => p.then(() => undefined, () => undefined));
  return toSnapshot(n, old);
}
