/**
 * A wallet's deposits into and cash outs from Gloam's vaults, read from the
 * vaults' own events, so a phone added from gloam.trade lists what that wallet
 * did on the web too (web lib/walletActivity reads the same moves).
 *
 * The whole history comes first from gloam.trade's copy of each vault's public
 * events (/api/vault-history, web lib/vaultHistory): the request names only the
 * network, never a wallet, and the phone picks its wallets' rows out of it here.
 * Each row the copy names is checked on the chain before it is listed: its
 * transaction's receipt must carry the same event, or, where the node keeps no
 * receipt that old (BNB Chain's public nodes), the vault must hold that deposit's
 * note or have spent that cash out's. Blocks after the copy's last one are read
 * from the chain itself. The copy also carries the network's payment-board
 * messages, which ./receivedHistory opens for the payments made to this account.
 *
 * Shielded(commitment, asset, amount, leafIndex, from) names the wallet that
 * deposited; Unshielded(nullifier, asset, to, amount) names where a cash out
 * went and its full amount, before the vault's fee, as the phone lists its own
 * cash outs (the receipt shows the fee and what arrived).
 *
 * Read only: eth_getLogs with the wallet as an indexed topic, receipts, two
 * vault reads and a block's time. Both of a network's vaults are read (the new
 * one and the one it moved from). Without the copy the chain read goes as far
 * back as the memo board's (a week, three days on Base and BNB Chain).
 * The wallet goes nowhere but the network's own RPC; on BNB Chain, where old
 * logs come through gloam.trade's proxy, a read names only the vault.
 */
import { createPublicClient, getAddress, parseAbiItem, parseEventLogs, type Address, type Hex, type PublicClient } from 'viem';

import type { Coin, Move } from '@/data/mock';

import { usdOf } from './balance';
import { MONEY_NETWORKS, type MoneyNetwork } from './config';
import { logClient, logParallel, RANGE_ERROR } from './logReads';
import { nodesOf } from './nodes';
import { addr, digits, vaultCopy, word, type VaultCopy } from './vaultCopy';

const SHIELDED = parseAbiItem('event Shielded(bytes32 indexed commitment, address indexed asset, uint256 amount, uint256 leafIndex, address indexed from)');
const UNSHIELDED = parseAbiItem('event Unshielded(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount)');
const vaultState = [
  { type: 'function', name: 'commitmentSeen', stateMutability: 'view', inputs: [{ name: 'commitment', type: 'bytes32' }], outputs: [{ type: 'bool' }] },
  { type: 'function', name: 'isSpent', stateMutability: 'view', inputs: [{ name: 'nullifier', type: 'bytes32' }], outputs: [{ type: 'bool' }] },
] as const;

export type WalletEntry = {
  kind: 'deposit' | 'cashout';
  chainId: number;
  network: string;
  pool: Address;
  asset: Address;
  /** A deposit's amount; a cash out's full amount, before the vault's fee. */
  amountWei: bigint;
  /** The deposit's note. */
  commitment?: Hex;
  /** The note a cash out spent. */
  nullifier?: Hex;
  to?: Address;
  /** The transaction it landed in. */
  tx?: Hex;
  at: number;
};

type Log = { args: Record<string, unknown>; blockNumber: bigint | null; transactionHash: Hex | null };

/** One message on a network's payment board (usually a sealed gloam2t. code), as the vault copy lists it. Anyone can post one. */
export type BoardMessage = { chainId: number; network: string; commitment: Hex; text: string; tx?: Hex; block: bigint };

/** What a scan found: the wallets' rows, and the payment-board messages for ./receivedHistory. */
export type WalletScan = { entries: WalletEntry[]; messages: BoardMessage[] };

/**
 * Whether the chain shows a row the copy named: the transaction's receipt carries the
 * same event from this vault; with no receipt to read, the vault holds the deposit's
 * note or has spent the cash out's.
 */
// Asks the node, and may: these are this wallet's own public deposits and cash outs, whose transaction it was
// just asked for. Answering from the copy these rows came from would only check the copy against itself.
async function onChain(c: PublicClient, pool: Address, e: WalletEntry, wallet: Address): Promise<boolean> {
  const same = (a: unknown, b: string | undefined) => typeof a === 'string' && !!b && a.toLowerCase() === b.toLowerCase();
  if (e.tx) {
    let logs: Log[] | null = null;
    try {
      const receipt = await c.getTransactionReceipt({ hash: e.tx });
      logs = parseEventLogs({ abi: [SHIELDED, UNSHIELDED], logs: receipt.logs.filter((l) => l.address.toLowerCase() === pool.toLowerCase()) }) as unknown as Log[];
    } catch (err) {
      // This node keeps no receipt that old: the vault's state below. Any other failure (a timeout,
      // a node down) proves nothing either way, so the row waits for the next read instead of
      // taking the copy's word for who and how much.
      if (!(err instanceof Error && err.name === 'TransactionReceiptNotFoundError')) return false;
    }
    if (logs) {
      return logs.some((l) => {
        const a = l.args;
        return e.kind === 'deposit'
          ? same(a.commitment, e.commitment) && same(a.from, wallet) && same(a.asset, e.asset) && a.amount === e.amountWei
          : same(a.nullifier, e.nullifier) && same(a.to, wallet) && same(a.asset, e.asset) && a.amount === e.amountWei;
      });
    }
  }
  try {
    return e.kind === 'deposit'
      ? await c.readContract({ address: pool, abi: vaultState, functionName: 'commitmentSeen', args: [e.commitment!] })
      : await c.readContract({ address: pool, abi: vaultState, functionName: 'isSpent', args: [e.nullifier!] });
  } catch {
    return false;
  }
}

async function logsIn(c: PublicClient, read: (from: bigint, to: bigint) => Promise<Log[]>, from: bigint, to: bigint, depth = 0): Promise<Log[]> {
  try {
    return await read(from, to);
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    if (!RANGE_ERROR.test(text) || to <= from || depth >= 12) throw e;
    const mid = from + (to - from) / 2n;
    return [...(await logsIn(c, read, from, mid, depth + 1)), ...(await logsIn(c, read, mid + 1n, to, depth + 1))];
  }
}

function clientFor(net: MoneyNetwork): PublicClient {
  return createPublicClient({ transport: nodesOf(net, { timeout: 15_000, retryCount: 1 }) }) as PublicClient;
}

async function firstBlock(c: PublicClient, net: MoneyNetwork, head: bigint, deploy: bigint): Promise<bigint> {
  const probe = head > 10_000n ? head - 10_000n : 0n;
  const [a, b] = await Promise.all([c.getBlock({ blockNumber: probe }), c.getBlock({ blockNumber: head })]);
  const secPerBlock = Math.max(0.05, Number(b.timestamp - a.timestamp) / Number(head - probe || 1n));
  const back = BigInt(Math.ceil(net.lookbackSec / secPerBlock));
  const from = head > back ? head - back : 0n;
  return from > deploy ? from : deploy;
}

/** Spans read at once per vault. */
const PARALLEL = 3;

/** Where each vault's read stopped and what it found, per wallet. In memory for the app's run. */
const cursors = new Map<string, bigint>();
const found = new Map<string, WalletEntry[]>();

const txOf = (log: Log) => (log.transactionHash ? { tx: log.transactionHash.toLowerCase() as Hex } : {});

/** A block's time; estimated from the chain's pace where the node won't give that block. */
function clock(c: PublicClient, head: bigint) {
  const times = new Map<bigint, number>();
  let pace: Promise<{ at: number; sec: number }> | null = null;
  return async (n: bigint): Promise<number> => {
    if (times.has(n)) return times.get(n)!;
    let at: number;
    try {
      at = Number((await c.getBlock({ blockNumber: n })).timestamp) * 1000;
    } catch {
      pace ??= (async () => {
        const probe = head > 10_000n ? head - 10_000n : 0n;
        const [a, b] = await Promise.all([c.getBlock({ blockNumber: probe }), c.getBlock({ blockNumber: head })]);
        return { at: Number(b.timestamp) * 1000, sec: Math.max(0.05, Number(b.timestamp - a.timestamp) / Number(head - probe || 1n)) };
      })();
      let p: { at: number; sec: number };
      try {
        p = await pace;
      } catch (err) {
        pace = null;
        throw err;
      }
      at = Math.round(p.at - Number(head - n) * p.sec * 1000);
    }
    times.set(n, at);
    return at;
  };
}

/** The copy's rows for this wallet that the phone hasn't kept yet, each checked on the chain. */
async function rowsFromCopy(c: PublicClient, net: MoneyNetwork, pool: Address, wallet: Address, copy: VaultCopy, kept: WalletEntry[], timeOf: (n: bigint) => Promise<number>): Promise<WalletEntry[]> {
  const me = wallet.toLowerCase();
  const out: WalletEntry[] = [];
  const todo: { e: WalletEntry; bn: bigint }[] = [];
  for (const ev of copy.events) {
    if (!digits(ev.bn) || !addr(ev.a) || !digits(ev.v)) continue;
    const tx = word(ev.tx) ? { tx: ev.tx.toLowerCase() as Hex } : {};
    let e: WalletEntry;
    if (ev.k === 's' && addr(ev.f) && ev.f.toLowerCase() === me && Array.isArray(ev.c) && word(ev.c[0])) {
      e = { kind: 'deposit', chainId: net.chainId, network: net.name, pool, asset: ev.a, amountWei: BigInt(ev.v), commitment: ev.c[0].toLowerCase() as Hex, ...tx, at: 0 };
    } else if (ev.k === 'u' && addr(ev.r) && ev.r.toLowerCase() === me && word(ev.n)) {
      e = { kind: 'cashout', chainId: net.chainId, network: net.name, pool, asset: ev.a, amountWei: BigInt(ev.v), nullifier: ev.n.toLowerCase() as Hex, to: wallet, ...tx, at: 0 };
    } else continue;
    if (kept.some((k) => k.kind === e.kind && (k.commitment ?? k.nullifier) === (e.commitment ?? e.nullifier))) continue;
    todo.push({ e, bn: BigInt(ev.bn) });
  }
  // a few at a time: a long history means one receipt per row on the first read
  for (let i = 0; i < todo.length; i += PARALLEL) {
    const part = await Promise.all(
      todo.slice(i, i + PARALLEL).map(async ({ e, bn }) => {
        try {
          return (await onChain(c, pool, e, wallet)) ? { ...e, at: await timeOf(bn) } : null;
        } catch {
          return null;
        }
      }),
    );
    for (const row of part) if (row) out.push(row);
  }
  return out;
}

async function readVault(c: PublicClient, net: MoneyNetwork, pool: Address, deploy: bigint, wallet: Address, head: bigint, copy: VaultCopy | null = null): Promise<WalletEntry[]> {
  const slot = `${wallet.toLowerCase()}:${net.chainId}:${pool.toLowerCase()}`;
  const last = cursors.get(slot);
  const timeOf = clock(c, head);
  const fromCopy = copy ? await rowsFromCopy(c, net, pool, wallet, copy, found.get(slot) ?? [], timeOf) : [];
  if (fromCopy.length) found.set(slot, [...(found.get(slot) ?? []), ...fromCopy]);
  // After the copy's last block; never further back than the first read's window (a copy days old leaves a gap the next copy fills).
  const lookback = last === undefined ? await firstBlock(c, net, head, deploy) : 0n;
  const from = last !== undefined ? (last > 64n ? last - 64n : 0n) : copy && copy.toBlock + 1n > lookback ? copy.toBlock + 1n : lookback;
  const ranges: [bigint, bigint][] = [];
  for (let start = from; start <= head; start += net.logSpan) ranges.push([start, start + net.logSpan - 1n > head ? head : start + net.logSpan - 1n]);
  const ins: Log[] = [];
  const outs: Log[] = [];
  const many = logParallel(net, PARALLEL);
  // Where Gloam's proxy may answer, the read names only the vault and the wallet's rows are picked here.
  const named = !net.oldLogs;
  const isMe = (v: unknown) => typeof v === 'string' && v.toLowerCase() === wallet.toLowerCase();
  for (let i = 0; i < ranges.length; i += many) {
    const part = await Promise.all(
      ranges.slice(i, i + many).map(async ([a, b]) => [
        await logsIn(c, (x, y) => logClient(net, c, a, head).getLogs({ address: pool, event: SHIELDED, ...(named ? { args: { from: wallet } } : {}), fromBlock: x, toBlock: y }) as unknown as Promise<Log[]>, a, b),
        await logsIn(c, (x, y) => logClient(net, c, a, head).getLogs({ address: pool, event: UNSHIELDED, ...(named ? { args: { to: wallet } } : {}), fromBlock: x, toBlock: y }) as unknown as Promise<Log[]>, a, b),
      ]),
    );
    for (const [i2, o2] of part) {
      ins.push(...i2!.filter((l) => named || isMe(l.args.from)));
      outs.push(...o2!.filter((l) => named || isMe(l.args.to)));
    }
  }
  const kept = [...(found.get(slot) ?? [])];
  const has = (e: WalletEntry) => kept.some((k) => k.kind === e.kind && (k.commitment ?? k.nullifier) === (e.commitment ?? e.nullifier));
  for (const log of ins) {
    const commitment = log.args.commitment as Hex | undefined;
    const asset = log.args.asset as Address | undefined;
    const amount = log.args.amount as bigint | undefined;
    if (!commitment || !asset || amount === undefined || log.blockNumber === null) continue;
    const e: WalletEntry = { kind: 'deposit', chainId: net.chainId, network: net.name, pool, asset, amountWei: amount, commitment: commitment.toLowerCase() as Hex, ...txOf(log), at: await timeOf(log.blockNumber) };
    if (!has(e)) kept.push(e);
  }
  for (const log of outs) {
    const nullifier = log.args.nullifier as Hex | undefined;
    const asset = log.args.asset as Address | undefined;
    const amount = log.args.amount as bigint | undefined;
    if (!nullifier || !asset || amount === undefined || log.blockNumber === null) continue;
    const e: WalletEntry = { kind: 'cashout', chainId: net.chainId, network: net.name, pool, asset, amountWei: amount, nullifier: nullifier.toLowerCase() as Hex, to: wallet, ...txOf(log), at: await timeOf(log.blockNumber) };
    if (!has(e)) kept.push(e);
  }
  cursors.set(slot, head);
  found.set(slot, kept);
  return kept;
}

/**
 * The wallets' deposits and cash outs on every network, newest first, and each
 * network's payment-board messages. A network that can't be read is left out;
 * `report` hears about it (for the selftest).
 */
export async function scanWalletActivity(
  wallets: string[],
  nets: MoneyNetwork[] = MONEY_NETWORKS,
  report?: (network: string, error: unknown) => void,
  fetcher: typeof fetch = fetch,
): Promise<WalletScan> {
  const list = [...new Set(wallets.filter((w) => /^0x[0-9a-fA-F]{40}$/.test(w)).map((w) => getAddress(w)))];
  const entries: WalletEntry[] = [];
  const messages: BoardMessage[] = [];
  const posted = new Set<string>();
  await Promise.all(
    nets.map(async (net) => {
      try {
        const c = clientFor(net);
        const head = await c.getBlockNumber();
        const vaults: { pool: Address; deploy: bigint; old: boolean }[] = [
          { pool: net.pool, deploy: net.deployBlock, old: false },
          ...(net.legacy ? [{ pool: net.legacy.pool, deploy: net.legacy.deployBlock, old: true }] : []),
        ];
        for (const v of vaults) {
          const copy = await vaultCopy(net, v.pool, v.old, fetcher);
          // Both of a network's vaults post to one board: each message once.
          for (const m of copy?.memos ?? []) {
            if (!word(m.c) || typeof m.m !== 'string' || !digits(m.bn)) continue;
            const mark = `${net.chainId}:${m.c.toLowerCase()}:${m.m.length}:${m.bn}`;
            if (posted.has(mark)) continue;
            posted.add(mark);
            messages.push({ chainId: net.chainId, network: net.name, commitment: m.c.toLowerCase() as Hex, text: m.m, ...(word(m.tx) ? { tx: m.tx } : {}), block: BigInt(m.bn) });
          }
          for (const wallet of list) entries.push(...(await readVault(c, net, v.pool, v.deploy, wallet, head, copy)));
        }
      } catch (e) {
        report?.(net.name, e);
      }
    }),
  );
  return { entries: entries.sort((a, b) => b.at - a.at), messages };
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/**
 * History rows for what the phone doesn't list already: a deposit whose note it
 * holds shows from that note, a cash out it made itself from its own record
 * (matched by transaction). `commitments` are the notes' noteKeys. Holding the note a cash out spent says nothing about
 * where it was made, so a cash out is never left out for that.
 */
export function walletMoves(
  entries: WalletEntry[],
  known: { commitments: Set<string>; txs: Set<string> },
  prices: Record<string, number>,
  coinOf: (symbol: string) => Coin | undefined,
  nets: MoneyNetwork[] = MONEY_NETWORKS,
): Move[] {
  const out: Move[] = [];
  const seen = new Set<string>();
  for (const e of entries) {
    const mark = (e.commitment ?? e.nullifier ?? '').toLowerCase();
    if (!mark || seen.has(`${e.chainId}:${mark}`)) continue;
    if (e.tx && known.txs.has(e.tx)) continue;
    if (e.kind === 'deposit' && known.commitments.has(`${e.chainId}:${mark}`)) continue;
    const net = nets.find((n) => n.chainId === e.chainId);
    if (!net || e.amountWei <= 0n) continue;
    const value = usdOf(net, e.asset, e.amountWei, prices);
    if (!value) continue;
    seen.add(`${e.chainId}:${mark}`);
    out.push({
      id: `wa-${e.kind === 'deposit' ? 'd' : 'c'}-${e.chainId}-${mark}`,
      kind: e.kind === 'deposit' ? 'add' : 'cashout',
      who: e.kind === 'deposit' ? `From ${net.name}` : `To ${short(e.to ?? '')}`,
      at: e.at,
      usd: value.usd,
      coin: coinOf(value.symbol) ?? 'USDC',
      symbol: value.symbol,
      network: net.name,
      ...(e.kind === 'cashout' && e.to ? { to: e.to } : {}),
    });
  }
  return out;
}
