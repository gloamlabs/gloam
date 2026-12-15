/**
 * Server side of /api/vault-history: keeps each live network's vault history
 * (lib/vaultHistory: the pool's events with their nullifiers, and the payment
 * board's messages) current, so a wallet-notes rebuild loads it in one request
 * instead of walking the chain from the browser. Server only. The same design
 * as the leaf list (lib/leafIndexServer):
 *
 * - The first read walks the pool's and the board's history once; after that
 *   each refresh only reads the blocks since, re-reading a short overlap in
 *   case of a reorg. A walk too long for one request (BNB Chain's original
 *   vault) is read in parts over several calls (lib/walkInParts), keeping
 *   where it got to; until it is done the route answers 503.
 * - Kept in memory, and in Upstash Redis (lib/tractionStore) so a cold
 *   serverless instance starts from the last copy instead of the deploy block.
 * - Answers from the kept copy straight away and refreshes it in the
 *   background (single-flight, at most once per FRESH_MS per network). A copy
 *   older than STALE_OK_MS makes a request wait for the chain at most
 *   WALK_PACE.staleWaitMs (lib/walkInParts) before it gets that copy, and
 *   only no copy at all makes it wait for the whole read. The browser reads
 *   anything after the copy's toBlock itself.
 * - Self-checks before serving: every deposit's own leafIndex must match its
 *   position, and the leaf count must match the pool's nextIndex() at the block
 *   read. On a mismatch the whole history is read again once.
 *
 * Browsers never trust this copy on its own: they rebuild the tree from its
 * inserts and check the root against the pool on chain, check what it says
 * about each note they find (spent or not) against the pool, and walk the
 * chain themselves if either does not match (lib/walletScanSource). Nothing a
 * browser sends here identifies a user or a note; the copy is the same public
 * data for everyone.
 */

import { createPublicClient, parseAbi, type PublicClient } from "viem";
import { getNetwork, isNetworkWritable, type GloamNetwork, type NetworkKey } from "./networks";
import { oldVaultNetwork } from "./pqVaults";
import { cacheGetJson, cacheSetJson } from "./tractionStore";
import { walkLogs, walkTuning, type WalkTuning } from "./leafIndex";
import { WALK_PACE, walkInParts, within, type WalkProgress } from "./walkInParts";
import {
  boardFloor,
  decodeHistory,
  decodeMemos,
  historyLeafCount,
  numberHistory,
  parseVaultHistory,
  replaceHistoryFrom,
  type HistoryEvent,
  type HistoryMemo,
  type VaultHistory,
} from "./vaultHistory";
import { assertServerRpc, serverTransport } from "@/lib/serverRpc";

const FRESH_MS = 2_000;
/**
 * Serve a kept copy at most this old without waiting for a refresh. Browsers
 * check a copy against the pool's root at its toBlock, and Robinhood's public
 * RPC keeps only about ten minutes of past state, so keep this well under that.
 */
const STALE_OK_MS = 5 * 60_000;
const REORG_OVERLAP = 64n;
const REDIS_PREFIX = "gloam:history:v1";
const REDIS_TTL_SEC = 30 * 86_400;
/** Redis write at most this often when nothing new happened. */
const SAVE_EVERY_MS = 60_000;
/** The shortest gap between two writes of the shared copy; another instance reads at most this far behind and walks the rest. */
const MIN_SAVE_GAP_MS = 15_000;
/** An unfinished walk's progress is kept this long. */
const PROGRESS_TTL_SEC = 86_400;

const POOL_COUNT_ABI = parseAbi(["function nextIndex() view returns (uint256)"]);

type State = {
  toBlock: bigint;
  events: HistoryEvent[];
  memos: HistoryMemo[];
  readAt: number;
  savedAt: number;
  savedTip: string;
};

/** What a walk of the history reads. */
type Hist = { events: HistoryEvent[]; memos: HistoryMemo[] };

const states = new Map<string, State>();
/** Unfinished walks' progress, by stateId (also in Redis, for the next instance). */
const progress = new Map<string, WalkProgress<Hist>>();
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

/** A fingerprint of the copy, to skip Redis writes when nothing changed. */
function tipOf(st: Pick<State, "events" | "memos">): string {
  const e = st.events[st.events.length - 1];
  const m = st.memos[st.memos.length - 1];
  return `${st.events.length}:${e?.bn ?? ""}:${e?.li ?? ""}:${st.memos.length}:${m?.bn ?? ""}:${m?.li ?? ""}`;
}

function toHistory(n: GloamNetwork, st: Pick<State, "toBlock" | "events" | "memos" | "readAt">): VaultHistory {
  const from = boardFloor(n, n.payMemo);
  return {
    v: 1,
    chainId: n.chainId,
    pool: n.pool!,
    deployBlock: (n.deployBlock ?? 0n).toString(),
    toBlock: st.toBlock.toString(),
    leafCount: historyLeafCount(st.events),
    events: st.events,
    board: n.payMemo?.address ?? null,
    boardFrom: from === null ? null : from.toString(),
    memos: st.memos,
    at: st.readAt,
  };
}

/** What a kept copy of this network's vault must be (parseVaultHistory). */
function expectOf(n: GloamNetwork) {
  return { chainId: n.chainId, pool: n.pool!, board: n.payMemo?.address ?? null, boardFrom: boardFloor(n, n.payMemo) };
}

async function loadSaved(n: GloamNetwork): Promise<State | null> {
  const raw = await cacheGetJson<unknown>(`${REDIS_PREFIX}:${stateId(n)}`);
  const h = raw ? parseVaultHistory(raw, expectOf(n)) : null;
  if (!h) return null;
  return { toBlock: BigInt(h.toBlock), events: h.events, memos: h.memos, readAt: h.at, savedAt: Date.now(), savedTip: tipOf(h) };
}

const progressKey = (n: GloamNetwork) => `${REDIS_PREFIX}:walk:${stateId(n)}`;

/** Where an unfinished walk of the history got to, here or on another instance. */
async function loadProgress(n: GloamNetwork): Promise<WalkProgress<Hist> | null> {
  const mem = progress.get(stateId(n));
  if (mem) return mem;
  const raw = await cacheGetJson<unknown>(progressKey(n));
  const h = raw ? parseVaultHistory(raw, expectOf(n)) : null;
  return h ? { toBlock: BigInt(h.toBlock), data: { events: h.events, memos: h.memos } } : null;
}

async function keepProgress(n: GloamNetwork, p: WalkProgress<Hist>): Promise<void> {
  // Numbered, as a kept copy is. A gap (a log the node missed) can show only a
  // few parts after the miss, and every walk carried on from here would meet it
  // again: drop what was kept, so the next request reads from the deploy block.
  const events = numberHistory(p.data.events);
  if (!events) return dropProgress(n);
  progress.set(stateId(n), { toBlock: p.toBlock, data: { events, memos: p.data.memos } });
  await cacheSetJson(progressKey(n), toHistory(n, { toBlock: p.toBlock, events, memos: p.data.memos, readAt: Date.now() }), PROGRESS_TTL_SEC);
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

/** Numbered events if they add up: deposits at their own leafIndex, and the pool's count at the block read. */
function checked(events: HistoryEvent[], count: number | null): HistoryEvent[] | null {
  const numbered = numberHistory(events);
  if (!numbered) return null;
  return count == null || count === historyLeafCount(numbered) ? numbered : null;
}

/** The board's messages in [from, to], or none where the network has no board. */
async function readMemos(c: PublicClient, n: GloamNetwork, from: bigint, to: bigint): Promise<HistoryMemo[]> {
  const board = n.payMemo;
  const floor = boardFloor(n, board);
  if (!board || floor === null) return [];
  const start = from > floor ? from : floor;
  if (start > to) return [];
  return decodeMemos(await walkLogs(c, board.address, start, to, walkTuning(n.chainId, n.logRange)), board.emitsPoster);
}

/** The pool's events and the board's messages in [from, to]. */
async function readPart(c: PublicClient, n: GloamNetwork, tuning: WalkTuning, from: bigint, to: bigint): Promise<Hist> {
  const [logs, memos] = await Promise.all([walkLogs(c, n.pool!, from, to, tuning), readMemos(c, n, from, to)]);
  return { events: decodeHistory(logs), memos };
}

function addPart(before: Hist, from: bigint, part: Hist): Hist {
  return { events: replaceHistoryFrom(before.events, from, part.events), memos: replaceHistoryFrom(before.memos, from, part.memos) };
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
  const walk = (start: WalkProgress<Hist>) =>
    walkInParts({
      start,
      to: latest,
      partBlocks,
      deadline,
      keepBelow: latest - REORG_OVERLAP,
      read: (from, to) => readPart(c, n, tuning, from, to),
      add: addPart,
      keep: (p) => keepProgress(n, p),
    });
  // Carry on from the furthest point read: an earlier call's unfinished walk,
  // else the kept copy (re-reading a short overlap in case of a reorg).
  const kept = !prev || latest - prev.toBlock > partBlocks ? await loadProgress(n) : null;
  let events: HistoryEvent[] | null = null;
  let memos: HistoryMemo[] = [];
  if (kept && kept.toBlock > (prev?.toBlock ?? deploy - 1n) && kept.toBlock < latest) {
    const got = await walk(kept);
    events = checked(got.events, await countP);
    memos = got.memos;
  } else if (prev) {
    const from = prev.toBlock - REORG_OVERLAP + 1n > deploy ? prev.toBlock - REORG_OVERLAP + 1n : deploy;
    const got = await walk({ toBlock: from - 1n, data: { events: prev.events, memos: prev.memos } });
    events = checked(got.events, await countP);
    memos = got.memos;
  }
  if (!events) {
    // First read, or what was kept no longer adds up: read the whole history.
    if (kept || progress.has(id)) await dropProgress(n);
    const got = await walk({ toBlock: deploy - 1n, data: { events: [], memos: [] } });
    events = checked(got.events, await countP);
    memos = got.memos;
    if (!events) {
      await dropProgress(n);
      throw new Error("vault history does not match the pool");
    }
  }
  if (kept || progress.has(id)) await dropProgress(n);

  const st: State = {
    toBlock: latest,
    events,
    memos,
    readAt: Date.now(),
    savedAt: prev?.savedAt ?? 0,
    savedTip: prev?.savedTip ?? "",
  };
  const tip = tipOf(st);
  // a busy pool changes its tip every block: write the shared copy at most every MIN_SAVE_GAP_MS
  const sinceSave = Date.now() - st.savedAt;
  if ((tip !== st.savedTip && sinceSave > MIN_SAVE_GAP_MS) || sinceSave > SAVE_EVERY_MS) {
    await cacheSetJson(`${REDIS_PREFIX}:${id}`, toHistory(n, st), REDIS_TTL_SEC);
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
 * The live pool's history for a network (its old vault's with `vault` "old",
 * while the network has one), or null when it has no such pool.
 * A kept copy under STALE_OK_MS old is returned at once; if it is over
 * FRESH_MS old a refresh is handed to `background` (e.g. next/server `after`)
 * so the next caller gets a newer one.
 */
export async function getVaultHistory(
  key: NetworkKey,
  background: (task: () => Promise<void>) => void = (task) => void task(),
  vault: "live" | "old" = "live"
): Promise<VaultHistory | null> {
  const live = getNetwork(key);
  // "old": the vault a network used before its post-quantum one (lib/pqVaults), while notes move out of it
  const n = vault === "old" ? oldVaultNetwork(live) : live;
  if (!n || !isNetworkWritable(n) || !n.pool) return null;
  // BNB Chain with no GLOAM_RPC_URL_56: no history from its public RPCs (ServerRpcMissingError, a 503)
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
    return toHistory(n, st);
  }
  const p = refreshOnce(n);
  // no copy at all: wait for the read (a WalkUnfinishedError means come back later)
  if (!st) return toHistory(n, await p);
  // an old copy: wait a moment for the refresh, else answer with the copy (the
  // browser reads what came after it) and let the refresh finish after the response
  const old = st;
  const done = await within(p.then((s) => s, () => old), WALK_PACE.staleWaitMs);
  if (done) return toHistory(n, done);
  background(() => p.then(() => undefined, () => undefined));
  return toHistory(n, old);
}
