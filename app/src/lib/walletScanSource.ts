/**
 * Where a wallet-notes rebuild (lib/walletNotes rebuildFromChain) gets the
 * vault's history (lib/vaultHistory), fastest first:
 *   1. The server's kept copy (/api/vault-history, lib/vaultHistoryServer),
 *      one request, and the blocks after it read from the chain here.
 *   2. If the copy is missing, slow, malformed or fails a check: the vault's
 *      and the board's logs walked here from their first blocks.
 *
 * The copy is used only if the tree its inserts (and the blocks after it)
 * rebuild has the root the pool had at the copy's last block, as lib/treeSync
 * checks a saved leaf list: no note left out, added or moved.
 * A copy that left out a board message or misstated a depositor could only
 * lose a note from the result, never add one: the scan keeps a note only when
 * its secret opens the commitment on chain.
 *
 * What the copy says was spent is taken as it stands. It is never checked note
 * by note against the pool: asking the pool whether one note is spent tells the
 * RPC that answers which nullifiers this browser holds (lib/vaultState). The
 * server can't name a spend of a note it doesn't hold the secret of, so a copy
 * can't make up a spend of yours; one that hid a real spend would show a spent
 * note as balance until a payment from it fails on chain. The copy comes from
 * the same host as the app's own code.
 *
 * Reads go through the app's own read client (lib/rhClient, lib/readTransport),
 * paced (lib/leafIndex walkLogsPaced, and `patient` for the pool's views): a
 * rate limit slows the rebuild instead of ending it or being taken for a copy
 * that doesn't check out, and progress is reported as it goes. The request to the server
 * names only the network; nothing in it says who asks or which notes are theirs,
 * and no read to the chain names one of their notes either.
 */

import { parseAbi, type Address, type Hex, type Log, type PublicClient } from "viem";
import { getNetwork, type GloamNetwork } from "./networks";
import { isRateLimitError, walkLogsPaced, walkTuning, type WalkTuning } from "./leafIndex";
import { rootsOfInserts } from "./treeSync";
import {
  boardFloor,
  decodeHistory,
  decodeMemos,
  historyInserts,
  numberHistory,
  parseVaultHistory,
  scanEventsOf,
  type HistoryEvent,
  type HistoryMemo,
  type VaultHistory,
} from "./vaultHistory";

/** What a rebuild needs to know of its network. */
export type ScanNet = Pick<GloamNetwork, "key" | "chainId" | "pool" | "deployBlock" | "payMemo" | "logRange">;

/** Where a rebuild is: the server's copy asked for, the chain read (blocks so far of all it reads), the copy checked, the notes looked for. */
export type ScanProgress =
  | { step: "copy" }
  | { step: "chain"; done: number; total: number }
  | { step: "check" }
  | { step: "notes" };

export type ScanHistory = {
  /** The SDK's scan input (WalletScanEvents). */
  events: ReturnType<typeof scanEventsOf>;
  /** The last block the history covers. */
  toBlock: bigint;
  /** The server's copy (checked) and the blocks after it, or the chain walked here. */
  from: "copy" | "chain";
};

/** The vault's events, and the board's messages when they were asked for, as read: what lib/vaultState keeps of a vault, and what a rebuild scans. */
export type VaultHistoryRead = {
  events: HistoryEvent[];
  memos: HistoryMemo[];
  /** The last block the history covers. */
  toBlock: bigint;
  /** The server's copy (checked) and the blocks after it, or the chain walked here. */
  from: "copy" | "chain";
};

/** Give up on the server's copy after this long and walk the chain instead (its first read of a network walks the whole history). */
const COPY_TIMEOUT_MS = 30_000;
/**
 * How a read of the pool's views waits out a rate limit, as walkLogsPaced: from
 * `firstWaitMs`, doubling, at most `maxWaitMs`, given up after `tries` in a row
 * (about 90 s of waiting). Changed only by the self-test.
 */
export const VIEW_PACE = { tries: 8, firstWaitMs: 1_000, maxWaitMs: 30_000 };

const POOL_VIEWS_ABI = parseAbi([
  "function currentRoot() view returns (bytes32)",
  "function isKnownRoot(bytes32 root) view returns (bool)",
  "function nextIndex() view returns (uint256)",
]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `read`, asked again after a rate limit (VIEW_PACE); a rate limit that never ends is thrown. */
async function patient<T>(read: () => Promise<T>): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await read();
    } catch (e) {
      if (!isRateLimitError(e) || n >= VIEW_PACE.tries) throw e;
      await sleep(Math.min(VIEW_PACE.maxWaitMs, VIEW_PACE.firstWaitMs * 2 ** (n - 1)));
    }
  }
}

/** The pool's root at `block`, or null where the node keeps no state that far back. A rate limit is thrown, not taken for a missing root. */
async function rootAt(client: PublicClient, pool: Address, block: bigint): Promise<Hex | null> {
  try {
    return await patient(() => client.readContract({ address: pool, abi: POOL_VIEWS_ABI, functionName: "currentRoot", blockNumber: block }));
  } catch (e) {
    if (isRateLimitError(e)) throw e;
    return null;
  }
}

/** Where the node keeps no state at the copy's block (lib/treeSync knownAndCurrent): a root the pool made, with nothing after it. */
async function knownAndCurrent(client: PublicClient, pool: Address, root: Hex, leafCount: number): Promise<boolean> {
  try {
    const known = await patient(() => client.readContract({ address: pool, abi: POOL_VIEWS_ABI, functionName: "isKnownRoot", args: [root] }));
    const next = await patient(() => client.readContract({ address: pool, abi: POOL_VIEWS_ABI, functionName: "nextIndex" }));
    return known && BigInt(leafCount) >= next;
  } catch (e) {
    if (isRateLimitError(e)) throw e;
    return false;
  }
}

const sameHex = (a: string | null | undefined, b: string | null | undefined) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

/** The server's copy for `pool`, or null if it is unavailable, slow, malformed or for another pool or board. Sends only the network. */
export async function fetchVaultCopy(net: ScanNet, pool: Address): Promise<VaultHistory | null> {
  if (typeof fetch !== "function") return null;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), COPY_TIMEOUT_MS);
  try {
    // a network's old vault (lib/pqVaults) has its own copy
    const old = getNetwork(net.key).legacyVault?.pool.toLowerCase() === pool.toLowerCase();
    const res = await fetch(`/api/vault-history?network=${net.key}${old ? "&vault=old" : ""}`, {
      signal: ctrl.signal,
      credentials: "omit",
      headers: { Accept: "application/json" },
    });
    if (!res.ok) return null;
    return parseVaultHistory(await res.json(), {
      chainId: net.chainId,
      pool,
      board: net.payMemo?.address ?? null,
      boardFrom: boardFloor(net, net.payMemo),
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

type Span = { address: Address; from: bigint; to: bigint };

/** Walk each span in turn (one walk at a time keeps the reads in flight bounded), reporting blocks read of all of them. */
async function walkSpans(client: PublicClient, spans: Span[], tuning: WalkTuning, onProgress?: (p: ScanProgress) => void): Promise<Log[][]> {
  const live = spans.filter((s) => s.from <= s.to);
  const total = live.reduce((t, s) => t + (s.to - s.from + 1n), 0n);
  let before = 0n;
  const out: Log[][] = [];
  for (const s of live) {
    const base = before;
    out.push(
      await walkLogsPaced(client, s.address, s.from, s.to, tuning, {
        onProgress: (done) => onProgress?.({ step: "chain", done: Number(base + done), total: Number(total) }),
      })
    );
    before += s.to - s.from + 1n;
  }
  return spans.map((s) => (s.from <= s.to ? out.shift()! : []));
}

/** Messages on the board from where its messages can start. */
function fromFloor(memos: HistoryMemo[], floor: bigint | null): HistoryMemo[] {
  return floor === null ? [] : memos.filter((m) => BigInt(m.bn) >= floor);
}

/**
 * The copy and the blocks after it, if the copy checks out against the pool.
 * Null when it does not; throws when the chain could not be read. Without
 * `withBoard` the board's messages are neither kept nor read.
 */
async function fromCopy(
  client: PublicClient,
  net: ScanNet,
  pool: Address,
  copy: VaultHistory,
  head: bigint,
  withBoard: boolean,
  onProgress?: (p: ScanProgress) => void
): Promise<VaultHistoryRead | null> {
  const baseTo = BigInt(copy.toBlock);
  const board = withBoard ? net.payMemo : null;
  const floor = boardFloor(net, board);
  // read alongside the blocks after the copy: Robinhood's public RPC keeps about ten minutes of past state
  const baseRootP = rootAt(client, pool, baseTo);
  baseRootP.catch(() => undefined); // awaited below; a walk that fails first leaves it unread
  const from = baseTo + 1n;
  const boardFrom = floor !== null && floor > from ? floor : from;
  const [poolLogs, boardLogs] = await walkSpans(
    client,
    [{ address: pool, from, to: head }, ...(board ? [{ address: board.address, from: boardFrom, to: head }] : [])],
    walkTuning(net.chainId, net.logRange),
    onProgress
  );
  onProgress?.({ step: "check" });
  const tail = decodeHistory(poolLogs ?? []);
  // the blocks after the copy continue its numbering: a deposit's own leafIndex must agree
  const events = numberHistory(copy.events.concat(tail));
  if (!events) return null;
  const memos = board ? fromFloor(copy.memos.concat(decodeMemos(boardLogs ?? [], board.emitsPoster)), floor) : [];
  const tailInserts = historyInserts(tail);
  const { root, checkpointRoot, leafCount } = await rootsOfInserts(historyInserts(events), copy.leafCount);
  const baseRoot = await baseRootP;
  if (baseRoot) {
    if (!sameHex(baseRoot, checkpointRoot)) return null;
    if (tailInserts.length) {
      const now = await rootAt(client, pool, BigInt(tailInserts[tailInserts.length - 1]!.bn));
      if (now && !sameHex(now, root)) return null;
    }
  } else if (!(await knownAndCurrent(client, pool, root, leafCount))) {
    // the node keeps no state at the copy's block: the root must be one the pool made, with nothing after it
    return null;
  }
  return { events, memos, toBlock: head > baseTo ? head : baseTo, from: "copy" };
}

/** The vault's (and with `withBoard` the board's) whole history, walked here. */
async function walkAll(
  client: PublicClient,
  net: ScanNet,
  pool: Address,
  head: bigint,
  withBoard: boolean,
  onProgress?: (p: ScanProgress) => void
): Promise<VaultHistoryRead> {
  const board = withBoard ? net.payMemo : null;
  const floor = boardFloor(net, board);
  const [poolLogs, boardLogs] = await walkSpans(
    client,
    [{ address: pool, from: net.deployBlock ?? 0n, to: head }, ...(board && floor !== null ? [{ address: board.address, from: floor, to: head }] : [])],
    walkTuning(net.chainId, net.logRange),
    onProgress
  );
  // as the chain gives them: a deposit carries its own leafIndex
  const events = decodeHistory(poolLogs ?? []);
  const memos = board ? decodeMemos(boardLogs ?? [], board.emitsPoster) : [];
  return { events, memos, toBlock: head, from: "chain" };
}

/**
 * `net`'s vault history, read through `client`: the server's copy when it
 * checks out, else the chain walked from the vault's first block. With
 * `board: false` (lib/vaultState) the board's messages are left out.
 * `copy: false` skips the server's copy; `walk: false` (lib/depositScan, which
 * has a narrower walk of its own) gives null instead of walking the chain.
 * Throws when the chain could not be read, a rate limit only after the walk ran
 * out of tries.
 */
export async function readVaultHistory(
  client: PublicClient,
  net: ScanNet,
  opts: { onProgress?: (p: ScanProgress) => void; copy?: boolean; board?: boolean; walk: false }
): Promise<VaultHistoryRead | null>;
export async function readVaultHistory(
  client: PublicClient,
  net: ScanNet,
  opts?: { onProgress?: (p: ScanProgress) => void; copy?: boolean; board?: boolean }
): Promise<VaultHistoryRead>;
export async function readVaultHistory(
  client: PublicClient,
  net: ScanNet,
  opts: { onProgress?: (p: ScanProgress) => void; copy?: boolean; board?: boolean; walk?: boolean } = {}
): Promise<VaultHistoryRead | null> {
  const pool = net.pool;
  if (!pool) throw new Error("This network has no vault yet.");
  if (client.chain && client.chain.id !== net.chainId) {
    // several vaults share one address: another chain's logs would read as this one's
    throw new Error(`Vault read for chain ${client.chain.id} asked for chain ${net.chainId}.`);
  }
  const withBoard = opts.board !== false;
  const head = client.getBlockNumber({ cacheTime: 0 });
  head.catch(() => undefined);
  if (opts.copy !== false) {
    opts.onProgress?.({ step: "copy" });
    const copy = await fetchVaultCopy(net, pool);
    if (copy) {
      try {
        const got = await fromCopy(client, net, pool, copy, await head, withBoard, opts.onProgress);
        if (got) return got;
      } catch (e) {
        // the chain is turning reads away: walking all of it would only ask it more
        if (isRateLimitError(e)) throw e;
      }
    }
  }
  if (opts.walk === false) return null;
  return walkAll(client, net, pool, await head, withBoard, opts.onProgress);
}

/** The vault's history for a rebuild of `net`'s notes (readVaultHistory, with the board), as the scan takes it. */
export async function readScanHistory(
  client: PublicClient,
  net: ScanNet,
  opts: { onProgress?: (p: ScanProgress) => void; copy?: boolean } = {}
): Promise<ScanHistory> {
  const got = await readVaultHistory(client, net, opts);
  return { events: scanEventsOf(got.events, got.memos), toBlock: got.toBlock, from: got.from };
}

/**
 * Read `net`'s vault history and scan it with `scan`. The scan itself is the
 * caller's (lib/walletNotes): nothing about the notes leaves this browser, and
 * no note found is asked about on chain afterwards.
 */
export async function scanVaultHistory<R>(
  client: PublicClient,
  net: ScanNet,
  scan: (events: ScanHistory["events"]) => Promise<R>,
  opts: { onProgress?: (p: ScanProgress) => void } = {}
): Promise<{ result: R; from: ScanHistory["from"] }> {
  if (!net.pool) throw new Error("This network has no vault yet.");
  const history = await readScanHistory(client, net, opts);
  opts.onProgress?.({ step: "notes" });
  return { result: await scan(history.events), from: history.from };
}
