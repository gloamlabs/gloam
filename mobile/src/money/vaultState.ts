/**
 * What each vault has spent and holds, kept on the phone, so that whether one of
 * your notes is spent, or whether a payment's note is in the vault, is answered
 * here and never asked of a node (web lib/vaultState).
 *
 * Why: the vault's views isSpent(nullifier), spent(nullifier) and
 * commitmentSeen(commitment) each name one note. Asked of a public RPC they tell
 * its operator which notes this IP holds, every time the balance loads, and tie
 * the notes to one another. A payment-board message anyone can post to a Gloam
 * address would make the phone ask about the note it names the moment it opened.
 *
 * How: every spend emits its nullifier and every note the vault takes emits its
 * commitment, so both sets are the vault's own logs. The first read of a vault
 * takes gloam.trade's public copy of its history (./vaultCopy) and the blocks
 * since; later ones only the new blocks, some of the last ones again in case they
 * were reorganised away. Those reads name the vault and a block range, the same
 * for anyone. The sets are public; they stay in the app's storage between runs.
 *
 * What is checked: after every read the vault's own note count (nextIndex) at the
 * same block must equal the notes known here, so a missing one is noticed. A copy's
 * notes answer commitmentSeen only once the tree they make has the vault's own root
 * (the money engine hashes it). A copy that fails is dropped and the vault read from
 * its first block on the chain. What a copy says was spent is taken as it stands:
 * no count of spends exists on chain. It can't invent a spend of your note (that
 * takes the note's secret); one that hid a real spend would show the note as balance
 * until a payment from it fails on chain.
 *
 * A read that fails throws. It never falls back to asking a node about a note, and
 * never answers "not spent" for want of an answer.
 */
import { createPublicClient, fallback, http, parseAbi, parseEventLogs, toFunctionSelector, type Address, type Chain, type EIP1193RequestFn, type Hex, type Log, type PublicClient, type Transport } from 'viem';

import { MONEY_NETWORKS, networkOfNote, oldVaultNetwork, type MoneyNetwork } from './config';
import { readLogs } from './logReads';
import { answerVaultAsks } from './prover/vaultAsk';
import { ask } from './prover/run';
import { asyncStorage, type BlobStore } from './vault/notes';
import { digits, vaultCopy, word, type VaultCopy } from './vaultCopy';

const POOL_ABI = parseAbi([
  'event Shielded(bytes32 indexed commitment, address indexed asset, uint256 amount, uint256 leafIndex, address indexed from)',
  'event Transferred(bytes32 indexed nullifier, bytes32[2] newCommitments)',
  'event Unshielded(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount)',
  // Older vaults have no SealedSwapped; it simply never matches there.
  'event SealedSwapped(bytes32 indexed nullifier, address indexed assetIn, address indexed assetOut, bytes32 newCommitmentOut, bytes32 newCommitmentChange)',
  'function nextIndex() view returns (uint256)',
  'function currentRoot() view returns (bytes32)',
]);

/** A read this recent answers another with no block named, ms: a balance's notes share one. */
const FRESH_MS = 1_500;
/** Ranges past which a fresh copy is quicker than reading on from where the phone stopped. */
const FAR = 24n;
const STORE_PREFIX = 'gloam.vault-state.v1:';
/** The most storage one vault's sets may take, in characters; a bigger vault is kept in memory only. */
const STORE_MAX = 1_000_000;
const ROOT_WAIT_MS = 60_000;

export class VaultReadError extends Error {
  constructor(message = 'Could not read the vault. Try again.') {
    super(message);
    this.name = 'VaultReadError';
  }
}

type State = {
  /** Every block up to this one is read. */
  toBlock: bigint;
  /** nullifier -> the block it was spent in */
  spent: Map<string, bigint>;
  /** commitment -> the block it was taken in, in the vault's own order */
  notes: Map<string, bigint>;
  /** The notes are the vault's own: read from the chain, or their tree has its root. */
  rooted: boolean;
  /** The vault's root at `toBlock`, while `rooted` is still to be shown. */
  root: string | null;
  /** When it was last read, ms (0: kept from an earlier run, to be read on). */
  at: number;
  /** The block it was last kept in storage at. */
  saved: bigint;
};

const states = new Map<string, State>();
const reading = new Map<string, Promise<State>>();
const rooting = new Map<string, Promise<boolean>>();
/** Copies that didn't check out, not used again while the app runs. */
const refused = new Set<string>();
/** Vaults being read from their first block: one cut short goes on from where it stopped. */
const walks = new Map<string, State>();
/** The newest block a receipt came from, per chain: a read after it must reach it. */
const landedAt = new Map<number, bigint>();

const keyOf = (net: MoneyNetwork) => `${net.chainId}:${net.pool.toLowerCase()}`;
const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** Some of the last blocks again on each read: minutes of them, for a reorg or a node a little behind. */
const overlapOf = (net: MoneyNetwork) => (net.logSpan / 4n < 2_000n ? net.logSpan / 4n : 2_000n);

/** A note's word as the vault logs it: 32 bytes, lower case. */
function norm(v: string): string {
  return `0x${BigInt(v).toString(16).padStart(64, '0')}`;
}

/* ------------------------------------------------------------ what the self-tests swap */

let store: BlobStore | null = null;
const blobs = () => (store ??= asyncStorage());

type RootOf = (commitments: string[]) => Promise<string>;
const engineRoot: RootOf = async (commitments) => (await ask({ op: 'rootOf', commitments })).root;
let rootOf: RootOf = engineRoot;

/** For the self-tests: another store, another hasher, and a clean start. `keep` leaves the store as it is (a new run of the app). */
export function resetVaultState(opts: { store?: BlobStore; rootOf?: RootOf } = {}) {
  states.clear();
  reading.clear();
  rooting.clear();
  refused.clear();
  walks.clear();
  landedAt.clear();
  if (opts.store) store = opts.store;
  if (opts.rootOf) rootOf = opts.rootOf;
}

/* ------------------------------------------------------------ the sets */

type Row = { spent?: string; notes: string[]; block: bigint };

function add(s: State, rows: readonly Row[]) {
  for (const r of rows) {
    if (r.spent) s.spent.set(r.spent, r.block);
    for (const c of r.notes) s.notes.set(c, r.block);
  }
}

function dropFrom(s: State, from: bigint) {
  for (const m of [s.spent, s.notes]) for (const [k, bn] of m) if (bn >= from) m.delete(k);
}

function rowsOfLogs(logs: Log[]): Row[] {
  const out: Row[] = [];
  for (const log of parseEventLogs({ abi: POOL_ABI, logs })) {
    if (log.removed || log.blockNumber === null) continue;
    const block = log.blockNumber;
    if (log.eventName === 'Shielded') out.push({ notes: [norm(log.args.commitment)], block });
    else if (log.eventName === 'Transferred') out.push({ spent: norm(log.args.nullifier), notes: log.args.newCommitments.map(norm), block });
    else if (log.eventName === 'SealedSwapped') out.push({ spent: norm(log.args.nullifier), notes: [norm(log.args.newCommitmentOut), norm(log.args.newCommitmentChange)], block });
    else if (log.eventName === 'Unshielded') out.push({ spent: norm(log.args.nullifier), notes: [], block });
  }
  return out;
}

/** The copy's events, or null when one is not what a vault emits. */
function rowsOfCopy(copy: VaultCopy): Row[] | null {
  const out: Row[] = [];
  let last = 0n;
  for (const e of copy.events) {
    const notes = Array.isArray(e?.c) ? e.c : null;
    const wanted = e?.k === 's' ? 1 : e?.k === 't' || e?.k === 'w' ? 2 : e?.k === 'u' ? 0 : -1;
    if (!notes || notes.length !== wanted || !notes.every(word) || !digits(e.bn)) return null;
    if (e.k !== 's' && !word(e.n)) return null;
    const block = BigInt(e.bn);
    if (block < last || block > copy.toBlock) return null;
    last = block;
    out.push({ notes: notes.map(norm), block, ...(e.k !== 's' ? { spent: norm(e.n as string) } : {}) });
  }
  return out;
}

const blank = (toBlock: bigint): State => ({ toBlock, spent: new Map(), notes: new Map(), rooted: false, root: null, at: 0, saved: 0n });

/* ------------------------------------------------------------ kept between runs */

async function load(net: MoneyNetwork): Promise<State | null> {
  try {
    const raw = await blobs().get(STORE_PREFIX + keyOf(net));
    if (!raw) return null;
    const j = JSON.parse(raw) as { v?: unknown; t?: unknown; r?: unknown; s?: unknown; c?: unknown };
    if (j.v !== 1 || !digits(j.t) || !Array.isArray(j.s) || !Array.isArray(j.c)) return null;
    const rows = (list: unknown[]) => {
      const m = new Map<string, bigint>();
      for (const r of list) {
        if (!Array.isArray(r) || !word(r[0]) || !Number.isSafeInteger(r[1])) return null;
        m.set(r[0], BigInt(r[1] as number));
      }
      return m;
    };
    const spent = rows(j.s);
    const notes = rows(j.c);
    if (!spent || !notes) return null;
    return { toBlock: BigInt(j.t), spent, notes, rooted: j.r === true, root: null, at: 0, saved: BigInt(j.t) };
  } catch {
    return null;
  }
}

async function save(net: MoneyNetwork, s: State): Promise<void> {
  s.saved = s.toBlock;
  const rows = (m: Map<string, bigint>) => [...m].map(([k, bn]) => [k, Number(bn)]);
  const text = JSON.stringify({ v: 1, t: s.toBlock.toString(), r: s.rooted, s: rows(s.spent), c: rows(s.notes) });
  const k = STORE_PREFIX + keyOf(net);
  try {
    if (text.length > STORE_MAX) await blobs().remove(k);
    else await blobs().set(k, text);
  } catch {
    // Storage full or off: kept in memory for this run.
  }
}

async function forget(net: MoneyNetwork): Promise<void> {
  try {
    await blobs().remove(STORE_PREFIX + keyOf(net));
  } catch {
    // Storage off: nothing was kept.
  }
}

/* ------------------------------------------------------------ reading */

/** The vault's note count (and root) at `block`. A node a little behind doesn't know the block yet: asked again, not guessed. */
async function chainAt(c: PublicClient, pool: Address, block: bigint, root: boolean): Promise<{ count: bigint; root: string | null }> {
  for (let i = 0; ; i++) {
    try {
      const [count, r] = await Promise.all([
        c.readContract({ address: pool, abi: POOL_ABI, functionName: 'nextIndex', blockNumber: block }),
        root ? c.readContract({ address: pool, abi: POOL_ABI, functionName: 'currentRoot', blockNumber: block }) : null,
      ]);
      return { count, root: r ? norm(r) : null };
    } catch (e) {
      if (i >= 3) throw e;
      await pause(400 * 2 ** i);
    }
  }
}

/** Reads `s` on to `head` and holds it against the vault's own count. False when they differ. */
async function readOn(c: PublicClient, net: MoneyNetwork, s: State, head: bigint): Promise<boolean> {
  // Answers nothing until the whole read is in and adds up.
  s.at = 0;
  for (let i = 0; i < 3; i++) {
    // A node behind the others answers short: the same blocks once more before anything is thrown away.
    if (i > 0) await pause(700 * i);
    const back = s.toBlock + 1n - overlapOf(net);
    const from = back > net.deployBlock ? back : net.deployBlock;
    const before = s.notes.size + s.spent.size;
    let start = from;
    const [chain] = await Promise.all([
      chainAt(c, net.pool, head, !s.rooted),
      readLogs(net, c, net.pool, from, head, (logs, to) => {
        // One range at a time, whole: a read cut short leaves the sets right up to `toBlock`.
        const rows = rowsOfLogs(logs);
        dropFrom(s, start);
        add(s, rows);
        s.toBlock = to;
        start = to + 1n;
      }),
    ]);
    if (chain.count === BigInt(s.notes.size)) {
      s.root = chain.root;
      s.at = Date.now();
      if (s.notes.size + s.spent.size !== before || s.saved === 0n || s.toBlock - s.saved > net.logSpan / 2n) void save(net, s);
      return true;
    }
  }
  return false;
}

/** The sets as gloam.trade's copy has them, with every spend the phone read itself (`prev`) kept. */
async function fromCopy(net: MoneyNetwork, prev: State | null): Promise<State | null> {
  if (refused.has(keyOf(net))) return null;
  const copy = (await vaultCopy(net, net.pool, net.vault === 'old')) ?? (await vaultCopy(net, net.pool, net.vault === 'old'));
  if (!copy || (prev && copy.toBlock <= prev.toBlock)) return null;
  const rows = rowsOfCopy(copy);
  if (!rows) return null;
  const s = blank(copy.toBlock);
  if (prev) for (const [k, bn] of prev.spent) if (bn + overlapOf(net) < prev.toBlock) s.spent.set(k, bn);
  add(s, rows);
  return s;
}

/** The vault from its first block, off the chain alone. */
function fromChain(net: MoneyNetwork): State {
  const k = keyOf(net);
  const s = walks.get(k) ?? { ...blank(net.deployBlock > 0n ? net.deployBlock - 1n : 0n), rooted: true };
  walks.set(k, s);
  return s;
}

/** The chain's head, or `want` once a node has reached it. */
async function headFor(c: PublicClient, want: bigint | undefined): Promise<bigint> {
  let tip = await c.getBlockNumber({ cacheTime: 0 });
  for (let i = 0; want !== undefined && tip < want && i < 6; i++) {
    await pause(500);
    tip = await c.getBlockNumber({ cacheTime: 0 });
  }
  return want !== undefined && tip < want ? want : tip;
}

async function run(c: PublicClient, net: MoneyNetwork, want: bigint | undefined): Promise<State> {
  const k = keyOf(net);
  const prev = states.get(k) ?? (await load(net));
  const tip = await headFor(c, want);
  if (prev && prev.at > 0 && prev.toBlock >= tip) {
    prev.at = Date.now();
    return prev;
  }
  const head = prev && prev.toBlock > tip ? prev.toBlock : tip;
  const far = !prev || (head - prev.toBlock) / net.logSpan > FAR;
  // Where to start, best first; the next only when what is known doesn't add up with the vault.
  const starts: (() => Promise<State | null>)[] = [];
  if (prev && !far) starts.push(async () => prev);
  starts.push(() => fromCopy(net, prev));
  if (prev && far) starts.push(async () => prev);
  starts.push(async () => fromChain(net));
  for (const start of starts) {
    const s = await start();
    if (!s) continue;
    const adds = await readOn(c, net, s, head);
    if (adds) states.set(k, s);
    if (walks.get(k) === s) walks.delete(k);
    if (adds) return s;
    if (s === prev) states.delete(k);
    else if (!s.rooted) refused.add(k);
  }
  throw new VaultReadError();
}

async function sync(c: PublicClient, net: MoneyNetwork, at?: bigint): Promise<State> {
  const k = keyOf(net);
  const least = at ?? landedAt.get(net.chainId);
  const ok = (s: State | undefined): s is State => s !== undefined && s.at > 0 && (at !== undefined ? s.toBlock >= at : Date.now() - s.at < FRESH_MS && (least === undefined || s.toBlock >= least));
  for (;;) {
    const kept = states.get(k);
    if (ok(kept)) return kept;
    const going = reading.get(k);
    if (!going) break;
    const s = await going;
    if (ok(s)) return s;
  }
  const p = run(c, net, least).finally(() => {
    if (reading.get(k) === p) reading.delete(k);
  });
  reading.set(k, p);
  return p;
}

/** The notes known here are the vault's own: the tree they make, in order, has its root. */
async function shown(net: MoneyNetwork, s: State): Promise<boolean> {
  if (s.rooted) return true;
  const k = keyOf(net);
  let p = rooting.get(k);
  if (!p) {
    // Taken together: the root is the vault's at the block these notes reach.
    const want = s.root;
    const list = [...s.notes.keys()];
    p = (async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(new VaultReadError()), ROOT_WAIT_MS)));
      const got = await Promise.race([rootOf(list), late]).finally(() => clearTimeout(timer));
      if (want === null || norm(got) !== want) return false;
      s.rooted = true;
      void save(net, s);
      return true;
    })().finally(() => rooting.delete(k));
    rooting.set(k, p);
  }
  return p;
}

/** Whether the vault had spent `nullifier` (by block `at`, when named). `c` reads the vault's logs. */
export async function vaultSpent(c: PublicClient, net: MoneyNetwork, nullifier: string, at?: bigint): Promise<boolean> {
  const s = await sync(c, net, at);
  const bn = s.spent.get(norm(nullifier));
  return bn !== undefined && (at === undefined || bn <= at);
}

/** Whether the vault holds or held `commitment` (by block `at`, when named). */
export async function vaultHolds(c: PublicClient, net: MoneyNetwork, commitment: string, at?: bigint): Promise<boolean> {
  let s = await sync(c, net, at);
  if (!(await shown(net, s))) {
    // The copy's notes are not the vault's: everything from the chain itself.
    const k = keyOf(net);
    refused.add(k);
    if (states.get(k) === s) states.delete(k);
    await forget(net);
    s = await sync(c, net, at);
    if (!(await shown(net, s))) throw new VaultReadError();
  }
  const bn = s.notes.get(norm(commitment));
  return bn !== undefined && (at === undefined || bn <= at);
}

/** A spend as the vault logged it: its transaction, every note that transaction made, and the address it paid out to (a cash out). */
export type VaultSpend = { hash: Hex; notes: string[]; to: string | null };

/**
 * The transaction that spent `nullifier`, looked for from a little before block
 * `from` (or the head, when that isn't known), or null when none did. The reads
 * name the vault and the blocks, the same for anyone; which spend is meant stays
 * on the phone.
 */
export async function spendIn(c: PublicClient, net: MoneyNetwork, nullifier: string, from: bigint | null): Promise<VaultSpend | null> {
  const want = norm(nullifier);
  const head = await c.getBlockNumber({ cacheTime: 0 });
  const back = (from !== null && from < head ? from : head) - overlapOf(net);
  const start = back > net.deployBlock ? back : net.deployBlock;
  const logs: Log[] = [];
  await readLogs(net, c, net.pool, start, head, (part) => void logs.push(...part));
  const events = parseEventLogs({ abi: POOL_ABI, logs }).filter((l) => !l.removed && l.transactionHash);
  const spent = events.find((l) => l.eventName !== 'Shielded' && norm(l.args.nullifier) === want);
  if (!spent) return null;
  const hash = spent.transactionHash as Hex;
  return { hash, notes: rowsOfLogs(logs.filter((l) => l.transactionHash === hash)).flatMap((r) => r.notes), to: spent.eventName === 'Unshielded' ? spent.args.to : null };
}

/** For each note asked about, the block its vault took it in and the one it was spent in (null: not there, not spent), up to `head`. */
export type NoteBlocks = { head: bigint; notes: { taken: bigint | null; spent: bigint | null }[] };

/** When these notes came and went, from what the phone already holds: no read is made. Null for a vault not read yet. */
export function noteBlocks(net: MoneyNetwork, notes: readonly { commitment: string; nullifier?: string }[]): NoteBlocks | null {
  const s = states.get(keyOf(net));
  if (!s || s.at === 0) return null;
  const has = (n: string | undefined): n is string => Boolean(n && n !== '0x');
  return {
    head: s.toBlock,
    notes: notes.map((n) => ({ taken: (has(n.commitment) && s.notes.get(norm(n.commitment))) || null, spent: (has(n.nullifier) && s.spent.get(norm(n.nullifier))) || null })),
  };
}

/** Reads a vault on, to block `at` when named, so that a question about it asks no node anything. */
export async function readVault(c: PublicClient, net: MoneyNetwork, at?: bigint): Promise<void> {
  await sync(c, net, at);
}

/** Reads these vaults on now, so the next question is answered at once. One that can't be read is left for then. */
export async function warmVaults(nets: MoneyNetwork[]): Promise<void> {
  await Promise.all(nets.map((net) => readVault(vaultClient(net), net).catch(() => undefined)));
}

/* ------------------------------------------------------------ the app's clients */

/** The vault views that name one note. */
const NOTE_VIEWS = new Set(['isSpent', 'spent', 'commitmentSeen']);
const SELECTORS = ['function isSpent(bytes32)', 'function spent(bytes32)', 'function commitmentSeen(bytes32)'].map((f) => toFunctionSelector(f).toLowerCase());
const MULTICALL3 = '0xca11bde05977b3631167028862be2a173976ca11';

/** The vault at `pool` on `net`'s chain, read over `net`'s own nodes, or null for an address that is no Gloam vault the app knows. */
function vaultAt(net: MoneyNetwork, pool: string): MoneyNetwork | null {
  const p = pool.toLowerCase();
  const known = [net, oldVaultNetwork(net), networkOfNote({ chainId: net.chainId, pool })].find((v) => v?.pool.toLowerCase() === p);
  return known ? { ...known, rpc: net.rpc, logRpc: net.logRpc, oldLogs: net.oldLogs } : null;
}

/** Whether an eth_call names one note of a vault the app knows, directly or inside a Multicall3 call. */
export function namesOneNote(net: MoneyNetwork, to: string | undefined, data: string | undefined): boolean {
  if (!to || !data) return false;
  const d = data.toLowerCase();
  if (to.toLowerCase() === MULTICALL3) return SELECTORS.some((s) => d.includes(s.slice(2)));
  return SELECTORS.includes(d.slice(0, 10)) && vaultAt(net, to) !== null;
}

/** `transport`, refusing a call that names one note: those are answered here, so one that gets this far went around. */
function guarded(net: MoneyNetwork, transport: Transport): Transport {
  return ((opts: Parameters<Transport>[0]) => {
    const t = transport(opts);
    const request = (async (args: { method: string; params?: unknown }, o?: unknown) => {
      if (args.method === 'eth_call') {
        const call = (Array.isArray(args.params) ? args.params[0] : undefined) as { to?: string; data?: string; input?: string } | undefined;
        if (namesOneNote(net, call?.to, call?.data ?? call?.input)) throw new VaultReadError('A read that names one note is answered on this phone, never sent to a node.');
      }
      return (t.request as (a: unknown, o?: unknown) => Promise<unknown>)(args, o);
    }) as EIP1193RequestFn;
    return { ...t, request };
  }) as Transport;
}

// The phone defines these chains without block times. Use a shorter
// interval only while a receipt is outstanding, leaving read caches and
// confirmation requirements intact. Keep a caller's explicit override.
const fastReceipts = new Set([4663, 46630, 99901, 99801, 8453, 84532, 4217, 42431, 56]);
function receiptInterval(chainId: number) {
  if (fastReceipts.has(chainId)) return 250;
  if (chainId === 1 || chainId === 11155111) return 2_000;
  return undefined;
}

/**
 * The client the app reads a network with: the vault views that name one note are
 * answered from the phone's own sets, every other read goes to the network's nodes.
 * A receipt it waits for moves the next answer up to that receipt's block.
 */
export function vaultClient(net: MoneyNetwork, opts: { timeout?: number; retryCount?: number; chain?: Chain } = {}): PublicClient {
  const { timeout = 15_000, retryCount = 1, chain } = opts;
  const plain = createPublicClient({ ...(chain ? { chain } : {}), transport: guarded(net, fallback(net.rpc.map((u) => http(u, { timeout, retryCount })))) }) as PublicClient;
  const landed = <R extends { blockNumber: bigint }>(r: R): R => {
    if (r.blockNumber > (landedAt.get(net.chainId) ?? 0n)) landedAt.set(net.chainId, r.blockNumber);
    return r;
  };
  return plain.extend((base) => ({
    readContract: (async (params: unknown) => {
      const p = params as { address: string; functionName: string; args?: readonly unknown[]; blockNumber?: bigint };
      const arg = p.args?.[0];
      if (NOTE_VIEWS.has(p.functionName) && typeof arg === 'string') {
        const vault = vaultAt(net, p.address);
        if (vault) return p.functionName === 'commitmentSeen' ? vaultHolds(base as PublicClient, vault, arg, p.blockNumber) : vaultSpent(base as PublicClient, vault, arg, p.blockNumber);
      }
      return (base.readContract as (x: unknown) => Promise<unknown>)(params);
    }) as PublicClient['readContract'],
    waitForTransactionReceipt: (async (a: Parameters<PublicClient['waitForTransactionReceipt']>[0]) =>
      landed(await base.waitForTransactionReceipt({ ...a, pollingInterval: a.pollingInterval ?? receiptInterval(net.chainId) }))) as PublicClient['waitForTransactionReceipt'],
    getTransactionReceipt: (async (a: Parameters<PublicClient['getTransactionReceipt']>[0]) => landed(await base.getTransactionReceipt(a))) as PublicClient['getTransactionReceipt'],
  })) as unknown as PublicClient;
}

// The money engine reads the chain itself inside the proving page; its questions about a note come here too.
answerVaultAsks(async (q) => {
  const net = MONEY_NETWORKS.find((n) => n.chainId === q.chainId);
  const vault = net && vaultAt({ ...net, rpc: q.rpc }, q.pool);
  if (!vault || !NOTE_VIEWS.has(q.view)) throw new VaultReadError();
  const c = vaultClient(vault);
  return (await c.readContract({
    address: vault.pool,
    abi: [{ type: 'function', name: q.view, stateMutability: 'view', inputs: [{ type: 'bytes32' }], outputs: [{ type: 'bool' }] }],
    functionName: q.view,
    args: [q.word as Hex],
    ...(q.at !== undefined ? { blockNumber: BigInt(q.at) } : {}),
  })) as boolean;
});
