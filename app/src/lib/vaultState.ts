/**
 * What each vault has spent and holds, kept in this browser, so that whether
 * one of your notes is spent, or whether a payment's note is in the vault, is
 * answered here and never asked of an RPC.
 *
 * Why: the pool's views `isSpent(nullifier)`, `spent(nullifier)` and
 * `commitmentSeen(commitment)` each name one note. Asked of a public RPC they
 * tell its operator which nullifiers and commitments this IP holds, every time
 * the balance syncs, on every network, and they link notes to one another. A
 * payment-board message that anyone can post to a Gloam address (lib/autoReceive)
 * would make the browser ask about the note it names, from its own IP, the
 * moment the message opened: a way to learn which IP holds an address.
 *
 * How: every spend emits its nullifier (Transferred, Unshielded, SealedSwapped)
 * and every note the vault takes emits its commitment (Shielded, Transferred,
 * SealedSwapped), so the two sets are the vault's own logs. The first read of a
 * vault takes the server's public copy of its history (/api/vault-history, the
 * same answer for everyone, checked against the pool's root as a rebuild checks
 * it, lib/walletScanSource), or walks the chain from the vault's first block
 * when there is no copy that checks out; after that only the blocks since are
 * read, from 64 blocks back so a reorg is read again. Those reads name the
 * vault and a block range, the same for anyone, and nothing of yours. The sets
 * live in memory, and in localStorage while they are small enough.
 *
 * Every Gloam vault the app knows (each network's, and its old vault once it
 * moved, lib/pqVaults) is answered this way: the app's read client
 * (lib/rhClient) answers those three views from here, and the browser's
 * transports refuse to send them (guardVaultReads), so a read that went around
 * the client fails instead of leaking. A failed sync fails the read: it never
 * falls back to asking the chain.
 *
 * Trust: a copy that checks out has the right notes in the right places; what
 * it says was spent is taken as it stands. The server can't make up a spend of
 * your note (it would need the note's secret); one that hid a real spend would
 * show the note as balance until a payment from it fails on chain. The same
 * host serves the app's code.
 */
import {
  decodeFunctionData,
  parseAbi,
  toFunctionSelector,
  type Address,
  type EIP1193RequestFn,
  type Hex,
  type PublicClient,
  type Transport,
} from "viem";
import { walkLogsPaced, walkTuning } from "./leafIndex";
import { allNetworks } from "./networks";
import { oldVaultNetwork } from "./pqVaults";
import { decodeHistory, type HistoryEvent } from "./vaultHistory";
import type { ScanNet } from "./walletScanSource";

/** Blocks read again on each sync, so what a reorg removed or replaced is read afresh (lib/autoReceive reads the board the same way). */
export const VAULT_STATE_OVERLAP = 64n;
/** A sync this recent answers a read with no block named, ms: many reads at once (a balance's notes) share one sync. */
const FRESH_MS = 1_500;
const STORE_PREFIX = "gloam.vaultState.v1:";
/** The most localStorage one vault's sets may take, in characters; a bigger vault is kept in memory only. */
const STORE_MAX_CHARS = 1_500_000;

/** What a vault has spent and taken in, as this browser knows it. */
export type VaultLookup = {
  chainId: number;
  pool: Address;
  /** Every block up to this one is read. */
  toBlock: bigint;
  /** True when the vault spent `nullifier` (by `atBlock`, when named). */
  isSpent(nullifier: string, atBlock?: bigint): boolean;
  /** True when the vault took in `commitment` (by `atBlock`, when named). */
  commitmentSeen(commitment: string, atBlock?: bigint): boolean;
};

type State = {
  chainId: number;
  pool: Address;
  toBlock: bigint;
  /** nullifier (lower case) -> block it was spent in */
  spent: Map<string, bigint>;
  /** commitment (lower case) -> block it was taken in */
  seen: Map<string, bigint>;
  /** When it was last synced, ms. */
  at: number;
};

const states = new Map<string, State>();
const syncing = new Map<string, Promise<State>>();
/** The newest block a receipt came from, per chain: a read after it must reach it. */
const landedAt = new Map<number, bigint>();
const keyOf = (chainId: number, pool: string) => `${chainId}:${pool.toLowerCase()}`;

/** The vault at `pool` on `chainId` as a read of its history needs it, or null for an address that is no Gloam vault the app knows. */
export function vaultNetFor(chainId: number, pool: string): ScanNet | null {
  const p = pool.toLowerCase();
  for (const n of allNetworks()) {
    if (n.chainId !== chainId) continue;
    if (n.pool && n.pool.toLowerCase() === p && n.deployBlock !== null) return n;
    const old = oldVaultNetwork(n);
    if (old?.pool && old.pool.toLowerCase() === p) return old;
  }
  return null;
}

function apply(s: State, events: readonly HistoryEvent[]): void {
  for (const e of events) {
    const bn = BigInt(e.bn);
    if (e.n) s.spent.set(e.n.toLowerCase(), bn);
    for (const c of e.c) s.seen.set(c.toLowerCase(), bn);
  }
}

function dropFrom(s: State, from: bigint): void {
  for (const m of [s.spent, s.seen]) for (const [k, bn] of m) if (bn >= from) m.delete(k);
}

function lookupOf(s: State): VaultLookup {
  const has = (m: Map<string, bigint>, k: string, at?: bigint) => {
    const bn = m.get(k.toLowerCase());
    return bn !== undefined && (at === undefined || bn <= at);
  };
  return {
    chainId: s.chainId,
    pool: s.pool,
    toBlock: s.toBlock,
    isSpent: (n, at) => has(s.spent, n, at),
    commitmentSeen: (c, at) => has(s.seen, c, at),
  };
}

/* ------------------------------------------------------------ kept between page loads, while small */

function storage(): Storage | null {
  try {
    return typeof window !== "undefined" && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

function save(s: State): void {
  const store = storage();
  if (!store) return;
  const k = STORE_PREFIX + keyOf(s.chainId, s.pool);
  try {
    const text = JSON.stringify({
      v: 1,
      t: s.toBlock.toString(),
      s: [...s.spent].map(([n, bn]) => [n, Number(bn)]),
      c: [...s.seen].map(([c, bn]) => [c, Number(bn)]),
    });
    if (text.length > STORE_MAX_CHARS) store.removeItem(k);
    else store.setItem(k, text);
  } catch {
    /* storage full or off: kept in memory for this page */
  }
}

const HEX32 = /^0x[0-9a-f]{64}$/;

function load(chainId: number, pool: Address): State | null {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(STORE_PREFIX + keyOf(chainId, pool));
    if (!raw) return null;
    const j = JSON.parse(raw) as { v?: unknown; t?: unknown; s?: unknown; c?: unknown };
    if (j.v !== 1 || typeof j.t !== "string" || !/^\d{1,20}$/.test(j.t) || !Array.isArray(j.s) || !Array.isArray(j.c)) return null;
    const read = (rows: unknown[]) => {
      const m = new Map<string, bigint>();
      for (const r of rows) {
        if (!Array.isArray(r) || typeof r[0] !== "string" || !HEX32.test(r[0]) || !Number.isSafeInteger(r[1])) return null;
        m.set(r[0], BigInt(r[1] as number));
      }
      return m;
    };
    const spent = read(j.s);
    const seen = read(j.c);
    if (!spent || !seen) return null;
    // read again from its last block on the first use: `at` 0
    return { chainId, pool, toBlock: BigInt(j.t), spent, seen, at: 0 };
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------ sync */

async function run(client: PublicClient, net: ScanNet, prev: State | null, want: bigint | undefined): Promise<State> {
  const pool = net.pool!;
  const tip = await client.getBlockNumber({ cacheTime: 0 });
  const head = want !== undefined && want > tip ? want : tip;
  if (prev && prev.toBlock >= head) {
    prev.at = Date.now();
    return prev;
  }
  if (prev) {
    const floor = net.deployBlock ?? 0n;
    const back = prev.toBlock + 1n - VAULT_STATE_OVERLAP;
    const from = back > floor ? back : floor;
    const logs = await walkLogsPaced(client, pool, from, head, walkTuning(net.chainId, net.logRange));
    const events = decodeHistory(logs);
    // nothing changes until the whole read is in: a lookup never sees half a sync
    dropFrom(prev, from);
    apply(prev, events);
    prev.toBlock = head;
    prev.at = Date.now();
    save(prev);
    return prev;
  }
  // loaded here, not with this module: lib/rhClient imports this one, and the history reader brings the tree code with it
  const { readVaultHistory } = await import("./walletScanSource");
  const got = await readVaultHistory(client, net, { board: false });
  const s: State = { chainId: net.chainId, pool, toBlock: got.toBlock, spent: new Map(), seen: new Map(), at: Date.now() };
  apply(s, got.events);
  // the history's own head can trail the one asked for (another RPC answered): read the rest
  if (s.toBlock < head) return run(client, net, s, head);
  save(s);
  return s;
}

async function sync(client: PublicClient, net: ScanNet, atLeast?: bigint): Promise<State> {
  const k = keyOf(net.chainId, net.pool!);
  // What a transaction did shows from its receipt on: a copy from just before it is not fresh.
  const least = atLeast ?? landedAt.get(net.chainId);
  const ok = (s: State | null | undefined): s is State =>
    Boolean(s) && (atLeast !== undefined || Date.now() - s!.at < FRESH_MS) && (least === undefined || s!.toBlock >= least);
  const running = syncing.get(k);
  if (running) {
    const s = await running;
    if (ok(s)) return s;
    return sync(client, net, atLeast);
  }
  let s = states.get(k) ?? null;
  if (ok(s)) return s;
  if (!s) {
    s = load(net.chainId, net.pool!);
    if (s) states.set(k, s);
  }
  const p = run(client, net, s, least)
    .then((got) => {
      states.set(k, got);
      return got;
    })
    .finally(() => syncing.delete(k));
  syncing.set(k, p);
  return p;
}

/**
 * What the vault at `vault.pool` on `vault.chainId` has spent and taken in,
 * read up to `head` (or the chain's head now). `vault` is a network (its
 * vault read from its first block) or a vault named by chain and address,
 * looked up among the networks the app knows: null when it is none of them.
 * Throws when the chain could not be read.
 */
export async function syncVaultState(
  client: PublicClient,
  vault: ScanNet | { chainId: number; pool: string | null },
  opts: { head?: bigint } = {}
): Promise<VaultLookup | null> {
  if (!vault.pool) return null;
  const net = "key" in vault && vault.deployBlock !== null ? vault : vaultNetFor(vault.chainId, vault.pool);
  if (!net) return null;
  if (client.chain && client.chain.id !== vault.chainId) {
    // several vaults share one address: another chain's logs would read as this one's
    throw new Error(`Vault read for chain ${client.chain.id} asked for chain ${vault.chainId}.`);
  }
  return lookupOf(await sync(client, net, opts.head));
}

/* ------------------------------------------------------------ the read client and the transports */

/** The pool views that name one note. */
const NOTE_VIEWS = new Set(["isSpent", "spent", "commitmentSeen"]);
const NOTE_SELECTORS = new Set(
  ["function isSpent(bytes32)", "function spent(bytes32)", "function commitmentSeen(bytes32)"].map((f) => toFunctionSelector(f).toLowerCase())
);

/**
 * `client`, with the pool views that name one note (isSpent, spent,
 * commitmentSeen) on a vault the app knows answered from this browser's sets
 * instead of the chain. Every other read is the client's own. In the browser
 * only (lib/rhClient): the server asks its own RPC and has nothing to hide.
 */
export function withLocalVaultReads(client: PublicClient): PublicClient {
  return client.extend((base) => ({
    readContract: (async (params: unknown) => {
      const p = params as { address?: string; functionName?: string; args?: readonly unknown[]; blockNumber?: bigint };
      const chainId = base.chain?.id;
      const arg = p.args?.[0];
      if (chainId !== undefined && p.address && p.functionName && NOTE_VIEWS.has(p.functionName) && p.args?.length === 1 && typeof arg === "string") {
        const net = vaultNetFor(chainId, p.address);
        if (net) {
          const at = typeof p.blockNumber === "bigint" ? p.blockNumber : undefined;
          const v = lookupOf(await sync(base as PublicClient, net, at));
          return p.functionName === "commitmentSeen" ? v.commitmentSeen(arg, at) : v.isSpent(arg, at);
        }
      }
      return (base.readContract as (x: unknown) => Promise<unknown>)(params);
    }) as PublicClient["readContract"],
    waitForTransactionReceipt: (async (a: Parameters<PublicClient["waitForTransactionReceipt"]>[0]) => {
      const r = await base.waitForTransactionReceipt(a);
      const chainId = base.chain?.id;
      if (chainId !== undefined && r.blockNumber > (landedAt.get(chainId) ?? 0n)) landedAt.set(chainId, r.blockNumber);
      return r;
    }) as PublicClient["waitForTransactionReceipt"],
  })) as unknown as PublicClient;
}

/** Thrown for a read that would name one note to the RPC. */
export class VaultNoteReadError extends Error {
  constructor() {
    super("A read that names one note is answered in this browser, never sent to an RPC.");
    this.name = "VaultNoteReadError";
  }
}

/** Multicall3's batch calls, viem's (aggregate3) and the rest. */
const MULTICALL_ABI = parseAbi([
  "function aggregate((address target, bytes callData)[] calls)",
  "function blockAndAggregate((address target, bytes callData)[] calls)",
  "function tryAggregate(bool requireSuccess, (address target, bytes callData)[] calls)",
  "function tryBlockAndAggregate(bool requireSuccess, (address target, bytes callData)[] calls)",
  "function aggregate3((address target, bool allowFailure, bytes callData)[] calls)",
  "function aggregate3Value((address target, bool allowFailure, uint256 value, bytes callData)[] calls)",
]);

/** Whether an eth_call to `to` with `data` names one note of a vault the app knows on `chainId`, directly or inside a Multicall3 call. */
export function namesOneNote(chainId: number, to: string | undefined, data: string | undefined): boolean {
  if (!to || !data || data.length < 10) return false;
  if (NOTE_SELECTORS.has(data.slice(0, 10).toLowerCase()) && vaultNetFor(chainId, to)) return true;
  let calls: readonly unknown[];
  try {
    const d = decodeFunctionData({ abi: MULTICALL_ABI, data: data as Hex });
    calls = (d.args[d.args.length - 1] ?? []) as readonly unknown[];
  } catch {
    return false;
  }
  return calls.some((c) => {
    const x = c as { target?: string; callData?: string };
    return namesOneNote(chainId, x.target, x.callData);
  });
}

/**
 * `transport`, refusing in the browser any eth_call that names one note of a
 * vault the app knows (namesOneNote): those are answered by withLocalVaultReads,
 * so one that reaches a transport went around it. On the server it is
 * `transport` unchanged.
 */
export function guardVaultReads<T extends Transport>(transport: T): T {
  return ((opts: Parameters<T>[0]) => {
    const t = transport(opts);
    const chainId = opts?.chain?.id;
    const request = (async (args: { method: string; params?: unknown }, o?: unknown) => {
      if (typeof window !== "undefined" && chainId !== undefined && args.method === "eth_call") {
        const call = (Array.isArray(args.params) ? args.params[0] : undefined) as { to?: string; data?: string; input?: string } | undefined;
        if (namesOneNote(chainId, call?.to, call?.data ?? call?.input)) throw new VaultNoteReadError();
      }
      return (t.request as (a: unknown, o?: unknown) => Promise<unknown>)(args, o);
    }) as EIP1193RequestFn;
    return { ...t, request };
  }) as unknown as T;
}

/** For the self-tests: forget every vault's sets, in memory and (unless `keepStorage`, a new page) in storage. */
export function resetVaultStateForTest(opts: { keepStorage?: boolean } = {}): void {
  states.clear();
  syncing.clear();
  landedAt.clear();
  const store = storage();
  if (!store || opts.keepStorage) return;
  for (let i = store.length - 1; i >= 0; i--) {
    const k = store.key(i);
    if (k?.startsWith(STORE_PREFIX)) store.removeItem(k);
  }
}
