/**
 * The vault's history as a wallet-notes rebuild reads it (lib/walletNotes
 * rebuildFromChain, the SDK's scanWalletNotes): every event of the pool with
 * what it shows on chain, and every message on the network's payment board.
 * Public chain data only, the same for everyone:
 *   - Shielded → a deposit: its note, token, amount and depositor
 *   - Transferred → a private send: the nullifier it spends, its two notes
 *   - SealedSwapped → the retired sealed trade: the nullifier, its two notes
 *   - Unshielded → a cash out: the nullifier, token, recipient and amount
 *   - PaymentMemo (the board) → a sealed message and the payment it names
 *
 * Shared by the server, which keeps a copy per network (lib/vaultHistoryServer,
 * /api/vault-history), and the browser, which checks that copy against the pool
 * and reads what came after it (lib/walletScanSource). Like the leaf list
 * (lib/leafIndex) both are read with address-only eth_getLogs, so Robinhood
 * Chain answers millions of blocks a read; the board logs only PaymentMemo, so
 * it is read the same way instead of with a topic (which Robinhood caps at
 * 100,000 blocks a read).
 */

import { parseAbi, parseEventLogs, type Address, type Hex, type Log } from "viem";
import type { RawInsert } from "./leafIndex";

export const POOL_HISTORY_ABI = parseAbi([
  "event Shielded(bytes32 indexed commitment, address indexed asset, uint256 amount, uint256 leafIndex, address indexed from)",
  "event Transferred(bytes32 indexed nullifier, bytes32[2] newCommitments)",
  "event Unshielded(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount)",
  // Older pools have no SealedSwapped; it simply never matches there.
  "event SealedSwapped(bytes32 indexed nullifier, address indexed assetIn, address indexed assetOut, bytes32 newCommitmentOut, bytes32 newCommitmentChange)",
]);

/** The board's event: the first testnet board also indexed the poster, every one since logs commitment and memo only. */
const MEMO_ABI = parseAbi(["event PaymentMemo(bytes32 indexed paymentCommitment, bytes memo)"]);
const MEMO_ABI_WITH_POSTER = parseAbi(["event PaymentMemo(bytes32 indexed paymentCommitment, address indexed poster, bytes memo)"]);

/** The longest message the board takes (GloamPayMemo.MAX_MEMO, lib/payMemo PAY_MEMO_MAX_BYTES). */
const MEMO_MAX = 8192;

/** One pool event in a compact, JSON-safe form. */
export type HistoryEvent = {
  /** s = deposit, t = private send, w = sealed swap, u = cash out */
  k: "s" | "t" | "w" | "u";
  /** The notes it inserts, in the pool's order (none for a cash out). */
  c: Hex[];
  /** The spent note's nullifier (t, w, u). */
  n?: Hex;
  /** Token: deposited (s), cashed out (u), or a sealed swap's output (w). */
  a?: Address;
  /** Amount in base units (s, u). */
  v?: string;
  /** Depositor (s). */
  f?: Address;
  /** Recipient of a cash out (u). */
  r?: Address;
  tx?: Hex;
  bn: string;
  li: number;
  /** Leaf index of c[0] (s, t, w). On a freshly decoded deposit it is the pool's own value; numberHistory sets it on every insert. */
  i?: number;
};

/** One message on the payment board, as text (usually a sealed gloam2t. code). Anyone can post one. */
export type HistoryMemo = {
  /** The payment's note (commitment) the message names. */
  c: Hex;
  m: string;
  tx?: Hex;
  bn: string;
  li: number;
};

/** What /api/vault-history returns. */
export type VaultHistory = {
  v: 1;
  chainId: number;
  pool: Address;
  deployBlock: string;
  /** Last block read: every event and message up to and including it is listed. */
  toBlock: string;
  /** Leaves the listed events insert. */
  leafCount: number;
  /** In chain order; each insert with its first leaf index `i`. */
  events: HistoryEvent[];
  /** The network's payment board, null where it has none. */
  board: Address | null;
  /** The first block the board was read from (the later of its deploy and the pool's). */
  boardFrom: string | null;
  /** In chain order. */
  memos: HistoryMemo[];
  /** When the server last read the chain (ms since epoch). */
  at: number;
};

// ------------------------------------------------------------------ decode

function meta(log: { transactionHash: Hex | null; blockNumber: bigint | null; logIndex: number | null }) {
  return {
    ...(log.transactionHash ? { tx: log.transactionHash } : {}),
    bn: (log.blockNumber ?? 0n).toString(),
    li: log.logIndex ?? 0,
  };
}

/** The pool's events among `logs` (other events of the pool are passed over), in chain order. */
export function decodeHistory(logs: Log[]): HistoryEvent[] {
  const out: HistoryEvent[] = [];
  for (const log of parseEventLogs({ abi: POOL_HISTORY_ABI, logs, strict: true })) {
    if (log.removed) continue;
    const base = meta(log);
    if (log.eventName === "Shielded") {
      const a = log.args;
      out.push({
        k: "s",
        c: [a.commitment],
        a: a.asset,
        v: a.amount.toString(),
        f: a.from,
        ...base,
        i: a.leafIndex <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(a.leafIndex) : -1,
      });
    } else if (log.eventName === "Transferred") {
      const pair = log.args.newCommitments;
      out.push({ k: "t", c: [pair[0], pair[1]], n: log.args.nullifier, ...base });
    } else if (log.eventName === "SealedSwapped") {
      const a = log.args;
      out.push({ k: "w", c: [a.newCommitmentOut, a.newCommitmentChange], n: a.nullifier, a: a.assetOut, ...base });
    } else if (log.eventName === "Unshielded") {
      const a = log.args;
      out.push({ k: "u", c: [], n: a.nullifier, a: a.asset, r: a.to, v: a.amount.toString(), ...base });
    }
  }
  return sortHistory(out);
}

/** Whether the vault at `pool` took in `commitment`, by a transaction's own logs: no read, so never a node a block behind. */
export function tookIn(logs: readonly Log[], pool: string, commitment: string): boolean {
  const own = logs.filter((l) => l.address.toLowerCase() === pool.toLowerCase());
  return decodeHistory(own).some((e) => e.c.some((c) => c.toLowerCase() === commitment.toLowerCase()));
}

function memoText(memo: Hex): string | null {
  const hex = memo.startsWith("0x") ? memo.slice(2) : memo;
  if (hex.length % 2 || hex.length / 2 > MEMO_MAX) return null;
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).trim();
  } catch {
    return null;
  }
}

/** The board's messages among `logs`, in chain order. One that is not text is passed over (the SDK's readPayMemos does the same). */
export function decodeMemos(logs: Log[], emitsPoster: boolean): HistoryMemo[] {
  const out: HistoryMemo[] = [];
  const parsed = parseEventLogs({ abi: emitsPoster ? MEMO_ABI_WITH_POSTER : MEMO_ABI, logs, strict: false });
  for (const log of parsed) {
    if (log.removed) continue;
    const args = log.args as { paymentCommitment?: Hex; memo?: Hex };
    if (!args.paymentCommitment || !args.memo) continue;
    const m = memoText(args.memo);
    if (!m) continue;
    out.push({ c: args.paymentCommitment, m, ...meta(log) });
  }
  return sortHistory(out);
}

/** Chain order: block, then log index. */
export function sortHistory<T extends { bn: string; li: number }>(items: T[]): T[] {
  return items.slice().sort((x, y) => {
    const bx = BigInt(x.bn);
    const by = BigInt(y.bn);
    if (bx !== by) return bx < by ? -1 : 1;
    return x.li - y.li;
  });
}

/** Keep what was read before `from`, take `fresh` for `from` onward (re-reading an overlap this way drops what a reorg removed). */
export function replaceHistoryFrom<T extends { bn: string; li: number }>(prev: T[], from: bigint, fresh: T[]): T[] {
  return sortHistory(prev.filter((r) => BigInt(r.bn) < from).concat(fresh.filter((r) => BigInt(r.bn) >= from)));
}

/** The events that insert leaves, as the leaf list's inserts (lib/leafIndex, lib/treeSync). */
export function historyInserts(events: HistoryEvent[]): RawInsert[] {
  const out: RawInsert[] = [];
  for (const e of events) {
    if (e.k === "u") continue;
    out.push({ k: e.k, c: e.c, ...(e.a ? { a: e.a } : {}), ...(e.v ? { v: e.v } : {}), ...(e.f ? { f: e.f } : {}), ...(e.tx ? { tx: e.tx } : {}), bn: e.bn, li: e.li, ...(e.i != null ? { i: e.i } : {}) });
  }
  return out;
}

export function historyLeafCount(events: HistoryEvent[]): number {
  let n = 0;
  for (const e of events) n += e.c.length;
  return n;
}

/**
 * Set each insert's first leaf index from its position. Null when a deposit's
 * own leafIndex disagrees, i.e. a log is missing or out of order.
 */
export function numberHistory(events: HistoryEvent[]): HistoryEvent[] | null {
  let next = 0;
  const out: HistoryEvent[] = [];
  for (const e of events) {
    if (e.k === "u") {
      const { i: _drop, ...rest } = e;
      void _drop;
      out.push(rest);
      continue;
    }
    if (e.k === "s" && e.i != null && e.i !== next) return null;
    out.push({ ...e, i: next });
    next += e.c.length;
  }
  return out;
}

/**
 * The SDK's scan input (WalletScanEvents) from the history. Typed here by shape
 * so this module stays free of the SDK; lib/walletScanSource hands it on.
 */
export function scanEventsOf(events: HistoryEvent[], memos: HistoryMemo[]) {
  const at = (e: { tx?: Hex; bn: string; li: number }) => ({ ...(e.tx ? { tx: e.tx } : {}), block: BigInt(e.bn), logIndex: e.li });
  const shields: { commitment: Hex; asset: Address; amount: bigint; leafIndex: number; from: Address; tx?: Hex; block: bigint; logIndex: number }[] = [];
  const transfers: { nullifier: Hex; commitments: readonly [Hex, Hex]; tx?: Hex; block: bigint; logIndex: number }[] = [];
  const sealedSwaps: typeof transfers = [];
  const unshields: { nullifier: Hex; asset: Address; to: Address; amount: bigint; tx?: Hex; block: bigint; logIndex: number }[] = [];
  for (const e of events) {
    if (e.k === "s") shields.push({ commitment: e.c[0]!, asset: e.a!, amount: BigInt(e.v!), leafIndex: e.i!, from: e.f!, ...at(e) });
    else if (e.k === "t") transfers.push({ nullifier: e.n!, commitments: [e.c[0]!, e.c[1]!], ...at(e) });
    else if (e.k === "w") sealedSwaps.push({ nullifier: e.n!, commitments: [e.c[0]!, e.c[1]!], ...at(e) });
    else unshields.push({ nullifier: e.n!, asset: e.a!, to: e.r!, amount: BigInt(e.v!), ...at(e) });
  }
  return {
    shields,
    transfers,
    unshields,
    sealedSwaps,
    memos: memos.map((m) => ({ commitment: m.c, memo: m.m, tx: m.tx ?? null, block: BigInt(m.bn) })),
  };
}

// ------------------------------------------------------------------ wire

const HEX32 = /^0x[0-9a-fA-F]{64}$/;
const ADDR = /^0x[0-9a-fA-F]{40}$/;
const UINT = /^\d{1,78}$/;

const isHex32 = (x: unknown): x is Hex => typeof x === "string" && HEX32.test(x);
const isAddr = (x: unknown): x is Address => typeof x === "string" && ADDR.test(x);
const isUint = (x: unknown): x is string => typeof x === "string" && UINT.test(x);

function validPlace(o: Record<string, unknown>): boolean {
  if (!isUint(o.bn)) return false;
  if (typeof o.li !== "number" || !Number.isSafeInteger(o.li) || o.li < 0) return false;
  return o.tx == null || isHex32(o.tx);
}

function validEvent(r: unknown): r is HistoryEvent {
  if (!r || typeof r !== "object") return false;
  const o = r as Record<string, unknown>;
  const leaves = o.k === "s" ? 1 : o.k === "t" || o.k === "w" ? 2 : o.k === "u" ? 0 : -1;
  if (leaves < 0 || !Array.isArray(o.c) || o.c.length !== leaves) return false;
  if (!o.c.every((x) => isHex32(x) && !/^0x0+$/.test(x))) return false;
  if (!validPlace(o)) return false;
  if (o.k === "s") return isAddr(o.a) && isUint(o.v) && isAddr(o.f) && typeof o.i === "number" && Number.isSafeInteger(o.i);
  if (!isHex32(o.n)) return false;
  if (o.k === "u") return isAddr(o.a) && isAddr(o.r) && isUint(o.v) && o.i == null;
  if (o.a != null && !isAddr(o.a)) return false;
  return typeof o.i === "number" && Number.isSafeInteger(o.i);
}

function validMemo(r: unknown): r is HistoryMemo {
  if (!r || typeof r !== "object") return false;
  const o = r as Record<string, unknown>;
  return isHex32(o.c) && typeof o.m === "string" && o.m.length > 0 && o.m.length <= MEMO_MAX && validPlace(o);
}

/** Strictly in chain order and no later than `toBlock`. */
function inOrder(items: { bn: string; li: number }[], toBlock: bigint): boolean {
  let prevBn = -1n;
  let prevLi = -1;
  for (const r of items) {
    const bn = BigInt(r.bn);
    if (bn > toBlock || bn < prevBn || (bn === prevBn && r.li <= prevLi)) return false;
    prevBn = bn;
    prevLi = r.li;
  }
  return true;
}

/**
 * Accept a copy only if it is well formed, for this chain, pool and board, in
 * strict chain order, its inserts numbered without gaps, and its board read
 * from no later than `boardFrom`. A shape check: the caller still has to check
 * the inserts against the pool's root, and what the copy says about a found
 * note's spend against the pool (lib/walletScanSource).
 */
export function parseVaultHistory(
  json: unknown,
  expect: { chainId: number; pool: Address; board: Address | null; boardFrom: bigint | null }
): VaultHistory | null {
  if (!json || typeof json !== "object") return null;
  const s = json as Record<string, unknown>;
  if (s.v !== 1 || s.chainId !== expect.chainId) return null;
  if (typeof s.pool !== "string" || s.pool.toLowerCase() !== expect.pool.toLowerCase()) return null;
  if (!isUint(s.toBlock) || !isUint(s.deployBlock)) return null;
  const toBlock = BigInt(s.toBlock);
  if (!Array.isArray(s.events) || !s.events.every(validEvent)) return null;
  if (!Array.isArray(s.memos) || !s.memos.every(validMemo)) return null;
  const events = s.events as HistoryEvent[];
  const memos = s.memos as HistoryMemo[];
  if (!inOrder(events, toBlock) || !inOrder(memos, toBlock)) return null;
  let next = 0;
  for (const e of events) {
    if (e.k === "u") continue;
    if (e.i !== next) return null;
    next += e.c.length;
  }
  if (s.leafCount !== next) return null;
  // the board: the network's own, read from where its messages can start
  if (expect.board) {
    if (!isAddr(s.board) || s.board.toLowerCase() !== expect.board.toLowerCase()) return null;
    if (!isUint(s.boardFrom) || (expect.boardFrom !== null && BigInt(s.boardFrom) > expect.boardFrom)) return null;
  } else if (s.board != null || memos.length) {
    return null;
  }
  return {
    v: 1,
    chainId: expect.chainId,
    pool: expect.pool,
    deployBlock: s.deployBlock,
    toBlock: s.toBlock,
    leafCount: next,
    events,
    board: expect.board ? (s.board as Address) : null,
    boardFrom: expect.board ? (s.boardFrom as string) : null,
    memos,
    at: typeof s.at === "number" ? s.at : 0,
  };
}

/** Where a vault's board is read from: the later of the board's deploy and the pool's (a message from before the pool can't be for one of its notes). */
export function boardFloor(pool: { deployBlock: bigint | null }, board: { deployBlock: bigint } | null): bigint | null {
  if (!board) return null;
  return pool.deployBlock != null && pool.deployBlock > board.deployBlock ? pool.deployBlock : board.deployBlock;
}
