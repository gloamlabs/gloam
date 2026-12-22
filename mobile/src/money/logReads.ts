/**
 * Which node answers a log read. Most networks' public RPCs keep every log, so
 * the network's own client reads them all. BNB Chain's keep about an hour of
 * them (measured 22 Dec 2026: older ranges are refused), so there a range older
 * than `oldLogs.recent` blocks is read through gloam.trade's read-only RPC
 * proxy, as the web app reads them (web lib/readTransport, lib/rpcProxyServer):
 * it takes only Gloam's vaults, the memo board and listed tokens, at most 5,000
 * blocks a query, and never a send. Recent ranges stay on the public RPC, with
 * the proxy after it. On Ethereum one public RPC keeps old logs and the other
 * drops them, so logs ask the first of those first (`logRpc`).
 */
import { createPublicClient, fallback, http, type PublicClient } from 'viem';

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
      own = createPublicClient({ transport: fallback(net.logRpc.map((u) => http(u, { timeout: 12_000, retryCount: 1 }))) }) as PublicClient;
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
