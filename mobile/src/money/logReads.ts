/**
 * Which node answers a log read. Most networks' public RPCs keep every log, so
 * the network's own client reads them all. BNB Chain's keep about an hour of
 * them (measured 22 Dec 2026: older ranges are refused), so there a range older
 * than `oldLogs.recent` blocks is read through gloam.trade's read-only RPC
 * proxy, as the web app reads them (web lib/readTransport, lib/rpcProxyServer):
 * it takes only Gloam's vaults, the memo board and listed tokens, at most 5,000
 * blocks a query, and never a send. Recent ranges stay on the public RPC, with
 * the proxy after it. On Ethereum one public RPC keeps old logs and the other
 * drops them, so logs ask the first of those first (`logRpc`); it stalls now and
 * then, so it gets a few seconds, then the other one is tried, then it again.
 */
import { createPublicClient, fallback, http, type Address, type Log, type PublicClient } from 'viem';

import { GLOAM_ORIGIN, type MoneyNetwork } from './config';

/** Calls the proxy takes in one JSON-RPC batch (web RPC_PROXY_MAX_BATCH). */
const BATCH = 20;
/** Ranges read at once where old logs come in batches: three full ones. */
const BATCHED = 3 * BATCH;

const readers = new Map<number, { old: PublicClient; recent: PublicClient }>();
const ordered = new Map<number, PublicClient>();

function readersOf(net: MoneyNetwork) {
  let r = readers.get(net.chainId);
  if (!r) {
    const proxy = http(`${GLOAM_ORIGIN}/api/rpc/${net.chainId}`, { timeout: 20_000, retryCount: 1, batch: { batchSize: BATCH } });
    r = {
      old: createPublicClient({ transport: proxy }) as PublicClient,
      recent: createPublicClient({ transport: fallback([http(net.rpc[0], { timeout: 12_000, retryCount: 0 }), proxy]) }) as PublicClient,
    };
    readers.set(net.chainId, r);
  }
  return r;
}

/** The client for the logs of a range starting at `from`, with the chain at `head`; `c` where one node keeps them all. */
export function logClient(net: MoneyNetwork, c: PublicClient, from: bigint, head: bigint): PublicClient {
  if (net.logRpc) {
    let own = ordered.get(net.chainId);
    if (!own) {
      const [first, ...rest] = net.logRpc;
      own = createPublicClient({
        transport: fallback([http(first, { timeout: 5_000, retryCount: 0 }), ...rest.map((u) => http(u, { timeout: 12_000, retryCount: 0 })), http(first, { timeout: 12_000, retryCount: 1 })]),
      }) as PublicClient;
      ordered.set(net.chainId, own);
    }
    return own;
  }
  if (!net.oldLogs) return c;
  const r = readersOf(net);
  return from + net.oldLogs.recent < head ? r.old : r.recent;
}

/** How many ranges to read at once: `usual`, or more where the reads go out in batches. */
export function logParallel(net: MoneyNetwork, usual: number): number {
  return net.oldLogs ? BATCHED : usual;
}

/** The node refusing a span as too wide or too big (the SDK's list, plus BNB Chain public nodes' "invalid parameters"). "Rate limit exceeded" is not that: asking for less, twice, makes it worse. */
export const RANGE_ERROR =
  /invalid parameters|block range|range (is )?too|exceeds? (the )?max|max(imum)? block|only \d+ are allowed|more than \d+ (results|logs)|too many (results|logs)|response size|query timeout|(?<!rate )limit exceeded|exceeds limit of \d+|logs matched by query/i;

async function logsBetween(net: MoneyNetwork, c: PublicClient, address: Address, from: bigint, to: bigint, head: bigint, depth = 0): Promise<Log[]> {
  try {
    return (await logClient(net, c, from, head).getLogs({ address, fromBlock: from, toBlock: to })) as Log[];
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    if (!RANGE_ERROR.test(text) || to <= from || depth >= 12) throw e;
    const mid = from + (to - from) / 2n;
    return [...(await logsBetween(net, c, address, from, mid, head, depth + 1)), ...(await logsBetween(net, c, address, mid + 1n, to, head, depth + 1))];
  }
}

/**
 * Every log of one contract from `from` to `head`, a few ranges at a time, handed
 * over in chain order as they come (`part`, with the last block they reach). It
 * names the contract and the blocks, nothing else.
 */
export async function readLogs(net: MoneyNetwork, c: PublicClient, address: Address, from: bigint, head: bigint, part: (logs: Log[], to: bigint) => void): Promise<void> {
  const many = logParallel(net, 3);
  for (let start = from; start <= head; ) {
    const ranges: [bigint, bigint][] = [];
    for (; ranges.length < many && start <= head; start += net.logSpan) ranges.push([start, start + net.logSpan - 1n > head ? head : start + net.logSpan - 1n]);
    const got = await Promise.all(ranges.map(([a, b]) => logsBetween(net, c, address, a, b, head)));
    const logs = got.flat().sort((x, y) => (x.blockNumber === y.blockNumber ? Number(x.logIndex) - Number(y.logIndex) : x.blockNumber! < y.blockNumber! ? -1 : 1));
    part(logs, ranges[ranges.length - 1]![1]);
  }
}
