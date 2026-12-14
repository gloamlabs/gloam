/**
 * Where a wallet-notes rebuild (lib/walletNotes rebuildFromChain) gets the
 * vault's history (lib/vaultHistory), fastest first:
 *   1. The server's kept copy (/api/vault-history, lib/vaultHistoryServer),
 *      one request, and the blocks after it read from the chain here.
 *   2. If the copy is missing, slow, malformed or fails a check: the vault's
 *      and the board's logs walked here from their first blocks.
 *
 * The copy is used only if
 *   - the tree its inserts (and the blocks after it) rebuild has the root the
 *     pool had at the copy's last block, as lib/treeSync checks a saved leaf
 *     list: no note left out, added or moved; and
 *   - after the scan, what it says about each note found (spent or not) is
 *     what the pool says (spendsMatchPool): a hidden or made-up spend can't
 *     show a spent note as balance, or hide one that isn't spent.
 * A copy that left out a board message or misstated a depositor could only
 * lose a note from the result, never add one: the scan keeps a note only when
 * its secret opens the commitment on chain.
 *
 * Reads go through the app's own read client (lib/rhClient, lib/readTransport),
 * paced (lib/leafIndex walkLogsPaced, and `patient` for the pool's views): a
 * rate limit slows the rebuild instead of ending it or being taken for a copy
 * that doesn't check out, and progress is reported as it goes. The request to the server
 * names only the network; nothing in it says who asks or which notes are theirs.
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

/** Give up on the server's copy after this long and walk the chain instead (its first read of a network walks the whole history). */
const COPY_TIMEOUT_MS = 30_000;
/** isSpent reads in flight at once: batched into multicalls by the read client where the chain has Multicall3, a few at a time where it doesn't. */
const SPENT_BATCH = 200;
const SPENT_BATCH_PLAIN = 4;
/**
 * How a read of the pool's views waits out a rate limit, as walkLogsPaced: from
 * `firstWaitMs`, doubling, at most `maxWaitMs`, given up after `tries` in a row
 * (about 90 s of waiting). Changed only by the self-test.
 */
export const VIEW_PACE = { tries: 8, firstWaitMs: 1_000, maxWaitMs: 30_000 };

const POOL_VIEWS_ABI = parseAbi([
  "function isSpent(bytes32 nullifier) view returns (bool)",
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
async function fetchCopy(net: ScanNet, pool: Address): Promise<VaultHistory | null> {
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
 * Null when it does not; throws when the chain could not be read.
 */
async function fromCopy(
  client: PublicClient,
  net: ScanNet,
  pool: Address,
  copy: VaultHistory,
  head: bigint,
  onProgress?: (p: ScanProgress) => void
): Promise<ScanHistory | null> {
  const baseTo = BigInt(copy.toBlock);
  const board = net.payMemo;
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
  const memos = fromFloor(copy.memos.concat(board ? decodeMemos(boardLogs ?? [], board.emitsPoster) : []), floor);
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
  return { events: scanEventsOf(events, memos), toBlock: head > baseTo ? head : baseTo, from: "copy" };
}

/** The vault's and the board's whole history, walked here. */
async function walkAll(client: PublicClient, net: ScanNet, pool: Address, head: bigint, onProgress?: (p: ScanProgress) => void): Promise<ScanHistory> {
  const board = net.payMemo;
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
  return { events: scanEventsOf(events, memos), toBlock: head, from: "chain" };
}

/**
 * The vault's history for a rebuild of `net`'s notes, read through `client`.
 * `copy: false` skips the server's copy (after one failed spendsMatchPool).
 * Throws when the chain could not be read, a rate limit only after the walk
 * ran out of tries.
 */
export async function readScanHistory(
  client: PublicClient,
  net: ScanNet,
  opts: { onProgress?: (p: ScanProgress) => void; copy?: boolean } = {}
): Promise<ScanHistory> {
  const pool = net.pool;
  if (!pool) throw new Error("This network has no vault yet.");
  if (client.chain && client.chain.id !== net.chainId) {
    // several vaults share one address: another chain's logs would read as this one's
    throw new Error(`Vault read for chain ${client.chain.id} asked for chain ${net.chainId}.`);
  }
  const head = client.getBlockNumber({ cacheTime: 0 });
  head.catch(() => undefined);
  if (opts.copy !== false) {
    opts.onProgress?.({ step: "copy" });
    const copy = await fetchCopy(net, pool);
    if (copy) {
      try {
        const got = await fromCopy(client, net, pool, copy, await head, opts.onProgress);
        if (got) return got;
      } catch (e) {
        // the chain is turning reads away: walking all of it would only ask it more
        if (isRateLimitError(e)) throw e;
      }
    }
  }
  return walkAll(client, net, pool, await head, opts.onProgress);
}

/**
 * True when the pool says of each note what the history did: spent or not.
 * Read at `block` (the history's last), or at the head where the node keeps no
 * state that far back (a note spent since then reads as a mismatch, and the
 * caller reads the chain itself, which sees that spend too).
 */
export async function spendsMatchPool(
  client: PublicClient,
  pool: Address,
  notes: readonly { nullifier: Hex; spent: boolean }[],
  block: bigint
): Promise<boolean> {
  // one multicall for a batch where the chain has Multicall3; a few calls at a time where it doesn't (Elysium)
  const batch = client.batch?.multicall && client.chain?.contracts?.multicall3 ? SPENT_BATCH : SPENT_BATCH_PLAIN;
  const read = async (at: bigint | null) => {
    const out: boolean[] = [];
    for (let i = 0; i < notes.length; i += batch) {
      const part = notes.slice(i, i + batch);
      out.push(
        ...(await patient(() =>
          Promise.all(
            part.map((n) =>
              client.readContract({
                address: pool,
                abi: POOL_VIEWS_ABI,
                functionName: "isSpent",
                args: [n.nullifier],
                ...(at !== null ? { blockNumber: at } : {}),
              })
            )
          )
        ))
      );
    }
    return out;
  };
  if (!notes.length) return true;
  let onChain: boolean[];
  try {
    onChain = await read(block);
  } catch (e) {
    if (isRateLimitError(e)) throw e;
    onChain = await read(null);
  }
  return notes.every((n, i) => Boolean(onChain[i]) === n.spent);
}

/** What a scan of the history says about the notes it found: spent or not (the SDK's WalletScanResult has this shape). */
type ScanFound = {
  notes: readonly { nullifier: Hex; spent: boolean }[];
  unread: readonly { nullifier: Hex }[];
};

/**
 * Read `net`'s vault history and scan it with `scan`. When the history came
 * from the server's copy, what the scan found (each note spent or not) is
 * checked against the pool, and on any mismatch the chain is read here and
 * scanned again. The scan itself is the caller's (lib/walletNotes): nothing
 * about the notes leaves this browser.
 */
export async function scanVaultHistory<R extends ScanFound>(
  client: PublicClient,
  net: ScanNet,
  scan: (events: ScanHistory["events"]) => Promise<R>,
  opts: { onProgress?: (p: ScanProgress) => void } = {}
): Promise<{ result: R; from: ScanHistory["from"] }> {
  const pool = net.pool;
  if (!pool) throw new Error("This network has no vault yet.");
  const history = await readScanHistory(client, net, opts);
  opts.onProgress?.({ step: "notes" });
  const result = await scan(history.events);
  if (history.from === "chain") return { result, from: "chain" };
  const said = [...result.notes.map((n) => ({ nullifier: n.nullifier, spent: n.spent })), ...result.unread.map((u) => ({ nullifier: u.nullifier, spent: false }))];
  if (await spendsMatchPool(client, pool, said, history.toBlock)) return { result, from: "copy" };
  // the copy hid or made up a spend of one of these notes: read the chain here instead
  const own = await readScanHistory(client, net, { ...opts, copy: false });
  opts.onProgress?.({ step: "notes" });
  return { result: await scan(own.events), from: "chain" };
}
