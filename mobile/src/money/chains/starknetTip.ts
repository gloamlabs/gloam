/**
 * Starknet's current block, as a point for the block clock (./starknetClock):
 * the block and when this phone read it. Read through gloam.trade's Starknet
 * proxy, like every other Starknet read; the network's current block says
 * nothing about whose transactions are whose. Null when it can't be read (the
 * clock keeps the points it has).
 */
import { GLOAM_ORIGIN } from '../config';
import type { ClockPoint } from './blockClock';

const RPC = `${GLOAM_ORIGIN}/api/starknet/rpc`;
const WAIT_MS = 8000;

export async function starknetBlockNow(): Promise<ClockPoint | null> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), WAIT_MS);
  try {
    const res = await fetch(RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'starknet_blockNumber', params: [] }),
      signal: stop.signal,
    });
    if (!res.ok) return null;
    const block = ((await res.json()) as { result?: unknown })?.result;
    return typeof block === 'number' && Number.isSafeInteger(block) && block > 0 ? [block, Date.now()] : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
