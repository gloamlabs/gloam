/**
 * Solana's current slot, as a point for the slot clock (./solanaClock): the
 * slot and when this phone read it. Read through gloam.trade's Solana proxy,
 * like every other Solana read; the network's current slot says nothing about
 * whose transactions are whose. Null when it can't be read (the clock keeps the
 * points it has).
 */
import { GLOAM_ORIGIN } from '../config';
import type { ClockPoint } from './solanaClock';

const RPC = `${GLOAM_ORIGIN}/api/solana/rpc`;
const WAIT_MS = 8000;

export async function solanaSlotNow(): Promise<ClockPoint | null> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), WAIT_MS);
  try {
    const res = await fetch(RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getSlot', params: [{ commitment: 'confirmed' }] }),
      signal: stop.signal,
    });
    if (!res.ok) return null;
    const slot = ((await res.json()) as { result?: unknown })?.result;
    return typeof slot === 'number' && Number.isSafeInteger(slot) && slot > 0 ? [slot, Date.now()] : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
