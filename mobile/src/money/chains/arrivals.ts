/**
 * Which payments into a private account on its own chain this phone has already
 * noticed, so a new one gets the same quiet "Money arrived" a payment into a
 * vault does (notify notifyArrived), once, and the first look at an account
 * (opened here today, years of history behind it) says nothing.
 *
 * What is kept is a short hash per payment, sealed under the account's own key
 * beside its moves (./moves): the transactions of a private account are not for
 * anyone who can read this phone's storage. Pure rules, checked by
 * scripts/selftest-chain-arrivals.mts.
 */
import { gcm } from '@noble/ciphers/aes.js';
import { sha256 } from '@noble/hashes/sha2';
import { Buffer } from 'buffer';

import type { Move } from '../../data/mock';
import { randomBytes } from '../vault/random';
import { movesStorageKey } from './moves';

/** Payments no longer in the history that are still remembered. */
const KEEP_GONE = 500;
const MARK = /^[0-9a-f]{16}$/;

/** Beside the account's moves, so deleting the account takes it too (moves isOwnersMovesKey). */
export const arrivalsKey = (owner: string, id: string) => `${movesStorageKey(owner, id)}:seen`;

const aad = (id: string) => new Uint8Array(Buffer.from(`gloam/chain-seen/v1:${id}`, 'utf8'));
const mark = (rowId: string) => Buffer.from(sha256(new Uint8Array(Buffer.from(rowId, 'utf8')))).toString('hex').slice(0, 16);

/** The payments account `id` was sent, from its Activity rows. One its sender took back, or can still take back, hasn't arrived. */
export function paidIn(id: string, moves: readonly Move[]): string[] {
  return moves.filter((m) => m.kind === 'in' && m.account?.history && !m.account.back && m.state !== 'arriving' && m.id.endsWith(`-${id}`)).map((m) => mark(m.id));
}

/** How many of `now` are new, and what to remember. `seen` null: never looked before, so nothing is new. */
export function arrivals(seen: readonly string[] | null, now: readonly string[]): { fresh: number; keep: string[] } {
  const list = [...new Set(now)];
  if (!seen) return { fresh: 0, keep: list };
  const before = new Set(seen);
  const here = new Set(list);
  return { fresh: list.filter((x) => !before.has(x)).length, keep: [...list, ...seen.filter((x) => !here.has(x)).slice(0, KEEP_GONE)] };
}

export function sealSeen(key: Uint8Array, id: string, list: readonly string[]): string {
  const nonce = randomBytes(12);
  const body = gcm(key, nonce, aad(id)).encrypt(new Uint8Array(Buffer.from(JSON.stringify(list), 'utf8')));
  return `v1.${Buffer.from(nonce).toString('base64')}.${Buffer.from(body).toString('base64')}`;
}

/** Null when nothing was kept, or it can't be opened: then the next look only takes note. */
export function openSeen(key: Uint8Array, id: string, text: string | null): string[] | null {
  const [v, n, b] = (text ?? '').split('.');
  if (v !== 'v1' || !n || !b) return null;
  try {
    const plain = gcm(key, new Uint8Array(Buffer.from(n, 'base64')), aad(id)).decrypt(new Uint8Array(Buffer.from(b, 'base64')));
    const list: unknown = JSON.parse(Buffer.from(plain).toString('utf8'));
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string' && MARK.test(x)) : null;
  } catch {
    return null;
  }
}
