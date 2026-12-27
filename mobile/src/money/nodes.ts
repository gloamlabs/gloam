/**
 * How the phone talks to a network's public nodes: one list, asked in order, and
 * patient with a node that says "too fast". Elysium has one public node and it
 * takes about seven reads a second (measured 27 Dec 2026: an eth_call or an
 * eth_getLogs counts, a bundled call counts once). viem gives up at once on the
 * code that node answers with (-32017), so a page asking for eight things failed.
 * There reads are bundled into one Multicall3 call, started six a second at most
 * across the whole app, and asked again after a short wait when refused.
 */
import { fallback, http, type Chain, type EIP1193RequestFn, type Transport } from 'viem';

import type { MoneyNetwork } from './config';

const MULTICALL3 = '0xcA11bde05977b3631167028862bE2a173976CA11';
/** Networks whose public node counts reads: how many start in one second. */
const PER_SECOND: Record<number, number> = { 99901: 6 };
const SECOND = 1_050;
/** Waits before asking again a node that refused for speed, ms. */
const WAITS = [400, 800, 1_100, 1_100, 1_600, 1_600];
/** What a counting node doesn't count. */
const FREE = new Set(['eth_blockNumber', 'eth_chainId', 'net_version']);

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** A node refusing for speed: nothing was read, and nothing sent. */
export function tooFast(e: unknown): boolean {
  for (let x = e as { code?: unknown; status?: unknown; message?: unknown; details?: unknown; cause?: unknown } | undefined, i = 0; x && i < 6; x = x.cause as typeof x, i++) {
    if (x.status === 429 || x.code === 429 || x.code === -32017 || x.code === -32007) return true;
    if (/rate limit|too many requests|requests? per second/i.test(`${typeof x.message === 'string' ? x.message : ''} ${typeof x.details === 'string' ? x.details : ''}`)) return true;
  }
  return false;
}

/** When the last few reads of a counting network started, or will. */
const starts = new Map<number, number[]>();
async function turn(chainId: number, method: string): Promise<void> {
  const most = PER_SECOND[chainId];
  if (!most || FREE.has(method)) return;
  const last = starts.get(chainId) ?? [];
  const now = Date.now();
  const at = last.length < most ? now : Math.max(now, last[last.length - most] + SECOND);
  last.push(at);
  starts.set(chainId, last.slice(-most));
  if (at > now) await sleep(at - now);
}

/** `transport`, waiting its turn on a network that counts reads and asking again when refused for speed. */
export function patient(chainId: number, transport: Transport): Transport {
  return ((opts: Parameters<Transport>[0]) => {
    const t = transport(opts);
    const request = (async (args: { method: string; params?: unknown }, o?: unknown) => {
      for (let i = 0; ; i++) {
        await turn(chainId, args.method);
        try {
          return await (t.request as (a: unknown, o?: unknown) => Promise<unknown>)(args, o);
        } catch (e) {
          if (i >= WAITS.length || !tooFast(e)) throw e;
          await sleep(WAITS[i] * (0.8 + Math.random() * 0.4));
        }
      }
    }) as EIP1193RequestFn;
    return { ...t, request };
  }) as Transport;
}

type HttpOptions = NonNullable<Parameters<typeof http>[1]>;

/** `net`'s public nodes, in order, the next asked when one fails. */
export const nodesOf = (net: Pick<MoneyNetwork, 'chainId' | 'rpc'>, opts: HttpOptions): Transport => patient(net.chainId, fallback(net.rpc.map((u) => http(u, opts))));

/** What a client needs to bundle its reads, on a network that counts them. Nothing elsewhere. */
export function bundled(net: Pick<MoneyNetwork, 'chainId' | 'name' | 'rpc'>, chain?: Chain): { chain?: Chain; batch?: { multicall: true } } {
  if (!PER_SECOND[net.chainId]) return chain ? { chain } : {};
  const base: Chain = chain ?? { id: net.chainId, name: net.name, nativeCurrency: { name: 'HYPE', symbol: 'HYPE', decimals: 18 }, rpcUrls: { default: { http: net.rpc } } };
  return { chain: { ...base, contracts: { ...base.contracts, multicall3: { address: MULTICALL3 } } }, batch: { multicall: true } };
}
