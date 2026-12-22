/**
 * gloam.trade's copy of a vault's public history (/api/vault-history, web
 * lib/vaultHistory): every event the vault emitted up to a block, and the
 * network's payment-board messages. The request names only the network, never a
 * wallet or a note, and the answer is the same for everyone. Used by
 * ./walletActivity (a wallet's own rows) and ./vaultState (what the vault has
 * spent and holds), which share one download.
 */
import type { Address, Hex } from 'viem';

import { GLOAM_ORIGIN, type MoneyNetwork } from './config';

/** How long a copy is used before it is asked for again (the server refreshes it after each request). */
const COPY_TTL_MS = 5 * 60_000;

/** One event in the copy (web lib/vaultHistory HistoryEvent): s deposit, t private send, w sealed swap, u cash out. */
export type CopyEvent = { k?: string; c?: unknown; n?: unknown; a?: unknown; v?: unknown; f?: unknown; r?: unknown; tx?: unknown; bn?: unknown };
export type CopyMemo = { c?: unknown; m?: unknown; tx?: unknown; bn?: unknown };
export type VaultCopy = { toBlock: bigint; events: CopyEvent[]; memos: CopyMemo[]; read: number };

export const word = (v: unknown): v is Hex => typeof v === 'string' && /^0x[0-9a-fA-F]{64}$/.test(v);
export const addr = (v: unknown): v is Address => typeof v === 'string' && /^0x[0-9a-fA-F]{40}$/.test(v);
export const digits = (v: unknown): v is string => typeof v === 'string' && /^\d{1,40}$/.test(v);

const copies = new Map<string, VaultCopy>();
/** Downloads under way, so two readers of one vault share one. */
const fetching = new Map<string, Promise<VaultCopy | null>>();

/** The copy of the vault at `pool` on `net` (`old`: the vault the network moved from), or null when there is none to use. */
export async function vaultCopy(net: MoneyNetwork, pool: string, old: boolean, fetcher: typeof fetch = fetch): Promise<VaultCopy | null> {
  const key = `${net.chainId}:${pool.toLowerCase()}`;
  const kept = copies.get(key);
  if (kept && Date.now() - kept.read < COPY_TTL_MS) return kept;
  let going = fetching.get(key);
  if (!going) {
    going = download(net, pool, old, fetcher).finally(() => fetching.delete(key));
    fetching.set(key, going);
  }
  const copy = await going;
  if (copy) copies.set(key, copy);
  return copy ?? kept ?? null;
}

async function download(net: MoneyNetwork, pool: string, old: boolean, fetcher: typeof fetch): Promise<VaultCopy | null> {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20_000);
  try {
    const res = await fetcher(`${GLOAM_ORIGIN}/api/vault-history?network=${encodeURIComponent(net.key)}${old ? '&vault=old' : ''}`, { signal: ctl.signal });
    if (!res.ok) return null;
    const d = (await res.json()) as { v?: unknown; chainId?: unknown; pool?: unknown; toBlock?: unknown; events?: unknown; memos?: unknown };
    if (d?.v !== 1 || d.chainId !== net.chainId || !addr(d.pool) || d.pool.toLowerCase() !== pool.toLowerCase() || !digits(d.toBlock) || !Array.isArray(d.events)) return null;
    return { toBlock: BigInt(d.toBlock), events: d.events as CopyEvent[], memos: Array.isArray(d.memos) ? (d.memos as CopyMemo[]) : [], read: Date.now() };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** For the self-tests: forget every copy. */
export function forgetCopies() {
  copies.clear();
  fetching.clear();
}
