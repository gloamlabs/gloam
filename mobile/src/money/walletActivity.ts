/**
 * A wallet's deposits into and cash outs from Gloam's vaults, read from the
 * vaults' own events, so a phone added from gloam.trade lists what that wallet
 * did on the web too (web lib/walletActivity reads the same moves).
 *
 * Shielded(commitment, asset, amount, leafIndex, from) names the wallet that
 * deposited; Unshielded(nullifier, asset, to, amount) names where a cash out
 * went and its full amount, before the vault's fee, as the phone lists its own
 * cash outs (the receipt shows the fee and what arrived).
 *
 * Read only: eth_getLogs with the wallet as an indexed topic, and a block's
 * time. Both of a network's vaults are read (the new one and the one it moved
 * from), the first read as far back as the memo board's (a week, three days on
 * Base, a day on BNB Chain), then only the new blocks. The wallet goes nowhere
 * but the network's own RPC.
 */
import { createPublicClient, fallback, getAddress, http, parseAbiItem, type Address, type Hex, type PublicClient } from 'viem';

import type { Coin, Move } from '@/data/mock';

import { usdOf } from './balance';
import { MONEY_NETWORKS, type MoneyNetwork } from './config';

const SHIELDED = parseAbiItem('event Shielded(bytes32 indexed commitment, address indexed asset, uint256 amount, uint256 leafIndex, address indexed from)');
const UNSHIELDED = parseAbiItem('event Unshielded(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount)');

/** The node refusing a span as too wide or too big (as in ./incoming). */
const RANGE_ERROR =
  /invalid parameters|block range|range (is )?too|exceeds? (the )?max|max(imum)? block|only \d+ are allowed|more than \d+ (results|logs)|too many (results|logs)|response size|query timeout|limit exceeded|exceeds limit of \d+|logs matched by query/i;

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
  return createPublicClient({ transport: fallback(net.rpc.map((u) => http(u, { timeout: 15_000, retryCount: 1 }))) }) as PublicClient;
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

async function readVault(c: PublicClient, net: MoneyNetwork, pool: Address, deploy: bigint, wallet: Address, head: bigint): Promise<WalletEntry[]> {
  const slot = `${wallet.toLowerCase()}:${net.chainId}:${pool.toLowerCase()}`;
  const last = cursors.get(slot);
  const from = last !== undefined ? (last > 64n ? last - 64n : 0n) : await firstBlock(c, net, head, deploy);
  const ranges: [bigint, bigint][] = [];
  for (let start = from; start <= head; start += net.logSpan) ranges.push([start, start + net.logSpan - 1n > head ? head : start + net.logSpan - 1n]);
  const ins: Log[] = [];
  const outs: Log[] = [];
  for (let i = 0; i < ranges.length; i += PARALLEL) {
    const part = await Promise.all(
      ranges.slice(i, i + PARALLEL).map(async ([a, b]) => [
        await logsIn(c, (x, y) => c.getLogs({ address: pool, event: SHIELDED, args: { from: wallet }, fromBlock: x, toBlock: y }) as unknown as Promise<Log[]>, a, b),
        await logsIn(c, (x, y) => c.getLogs({ address: pool, event: UNSHIELDED, args: { to: wallet }, fromBlock: x, toBlock: y }) as unknown as Promise<Log[]>, a, b),
      ]),
    );
    for (const [i2, o2] of part) {
      ins.push(...i2!);
      outs.push(...o2!);
    }
  }
  const times = new Map<bigint, number>();
  const timeOf = async (n: bigint) => {
    if (!times.has(n)) times.set(n, Number((await c.getBlock({ blockNumber: n })).timestamp) * 1000);
    return times.get(n)!;
  };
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
 * The wallets' deposits and cash outs on every network, newest first. A network
 * that can't be read is left out; `report` hears about it (for the selftest).
 */
export async function scanWalletActivity(
  wallets: string[],
  nets: MoneyNetwork[] = MONEY_NETWORKS,
  report?: (network: string, error: unknown) => void,
): Promise<WalletEntry[]> {
  const list = [...new Set(wallets.filter((w) => /^0x[0-9a-fA-F]{40}$/.test(w)).map((w) => getAddress(w)))];
  if (!list.length) return [];
  const out: WalletEntry[] = [];
  await Promise.all(
    nets.map(async (net) => {
      try {
        const c = clientFor(net);
        const head = await c.getBlockNumber();
        const vaults: [Address, bigint][] = [[net.pool, net.deployBlock], ...(net.legacy ? ([[net.legacy.pool, net.legacy.deployBlock]] as [Address, bigint][]) : [])];
        for (const wallet of list) for (const [pool, deploy] of vaults) out.push(...(await readVault(c, net, pool, deploy, wallet, head)));
      } catch (e) {
        report?.(net.name, e);
      }
    }),
  );
  return out.sort((a, b) => b.at - a.at);
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/**
 * History rows for what the phone doesn't list already: a deposit whose note it
 * holds shows from that note, a cash out it made itself from its own record
 * (matched by transaction). Holding the note a cash out spent says nothing about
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
    if (e.kind === 'deposit' && known.commitments.has(mark)) continue;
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
