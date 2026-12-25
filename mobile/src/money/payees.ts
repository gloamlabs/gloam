/**
 * Wallet addresses to send to again: the ones saved with a name, and the ones
 * used most.
 *
 * Each belongs to one kind, and is only ever offered for that kind: a Solana
 * private account is never offered for a cash out, nor an Ethereum address on
 * Starknet, where the money would be lost.
 *
 * Saved ones are kept per signed-in account in the Keychain or Keystore
 * (walletKeyStore savedPayeeStore): who someone pays is as private as what they
 * hold. The recovery backup carries them too, sealed with the notes, as
 * gloam.trade's does (./payeesBackup), so they are there on a new phone and on
 * the web. The most used are not kept anywhere; they are counted from this
 * phone's own sealed records of what it sent. Pure rules, checked by
 * scripts/selftest-payees.mts.
 */
import { Buffer } from 'buffer';
import { getAddress, isAddress, zeroAddress } from 'viem';

import type { ChainKey } from './chains/keys';
import { STELLAR_PRIVATE, isStellarAddress } from './chains/rules';
import type { KeyStore } from './vault/keyStore';

/** A public address to cash out to, on each kind of network; or a private account to pay on a chain that has its own. */
export type PayeeKind = 'evm' | ChainKey | `${ChainKey}-private`;
export const PAYEE_KINDS: readonly PayeeKind[] = ['evm', 'solana', 'starknet', 'stellar', 'solana-private', 'starknet-private', 'stellar-private'];

/** What each kind is called where kinds are listed together. */
export const PAYEE_LABEL: Record<PayeeKind, string> = {
  evm: '0x wallet',
  solana: 'Solana',
  starknet: 'Starknet',
  stellar: 'Stellar',
  'solana-private': 'Private account on Solana',
  'starknet-private': 'Private account on Starknet',
  'stellar-private': 'Private account on Stellar',
};

/** `filed`: the backup (./payeesBackup markOf) that has had this one, under this name, so it is not written there again. */
export type SavedPayee = { kind: PayeeKind; to: string; name: string; at: number; filed?: string };
/** One removed here, and when: a backup that still has it doesn't bring it back. `filed`: the backup it was taken out of. */
export type RemovedPayee = { kind: PayeeKind; to: string; at: number; filed?: string };
/** What is kept for one account. */
export type PayeeBook = { list: SavedPayee[]; removed: RemovedPayee[] };
export type SentTo = { kind: PayeeKind; to: string; at: number };
export type OftenPayee = { kind: PayeeKind; to: string; count: number; at: number };

export const MAX_SAVED = 50;
/** Enough to remember what was removed; the oldest drop off. */
const MAX_REMOVED = 100;
export const MAX_NAME = 24;

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** The address written one way, so the same one is the same text; null when it isn't an address of that kind. */
export function payeeAddress(kind: PayeeKind, text: string): string | null {
  const t = typeof text === 'string' ? text.trim() : '';
  if (kind === 'evm') return isAddress(t) && t.toLowerCase() !== zeroAddress ? getAddress(t) : null;
  if (kind === 'solana' || kind === 'solana-private') return BASE58.test(t) && t !== '1'.repeat(32) ? t : null;
  if (kind === 'stellar') return isStellarAddress(t) ? t : null;
  if (kind === 'stellar-private') return STELLAR_PRIVATE.test(t) ? t : null;
  if (!/^0x[0-9a-fA-F]{1,64}$/.test(t)) return null;
  const n = BigInt(t);
  // Below 2^160 it is an Ethereum address put in the wrong place: no Starknet account is there.
  if (n < 1n << 160n || n >= 1n << 251n) return null;
  return `0x${n.toString(16).padStart(64, '0')}`;
}

export const samePayee = (kind: PayeeKind, a: string, b: string): boolean => {
  const x = payeeAddress(kind, a);
  return x !== null && x === payeeAddress(kind, b);
};

/** The addresses of `kind` sent to most, then latest. Never your own, and never one already saved. */
export function oftenTo(kind: PayeeKind, sent: readonly SentTo[], skip: { own?: readonly string[]; saved?: readonly SavedPayee[] } = {}, max = 6): OftenPayee[] {
  const out = new Set<string>();
  for (const o of skip.own ?? []) {
    const a = payeeAddress(kind, o);
    if (a) out.add(a);
  }
  for (const s of skip.saved ?? []) if (s.kind === kind) out.add(s.to);
  const by = new Map<string, OftenPayee>();
  for (const s of sent) {
    if (s.kind !== kind) continue;
    const to = payeeAddress(kind, s.to);
    if (!to || out.has(to)) continue;
    const was = by.get(to);
    by.set(to, { kind, to, count: (was?.count ?? 0) + 1, at: Math.max(was?.at ?? 0, s.at) });
  }
  return [...by.values()].sort((a, b) => b.count - a.count || b.at - a.at).slice(0, max);
}

/**
 * An address that shows the same start and end as one you know but isn't it:
 * how a made-up address passes for a real one. The one it looks like, or null.
 */
export function lookAlike(kind: PayeeKind, text: string, known: readonly { kind: PayeeKind; to: string }[]): string | null {
  const to = payeeAddress(kind, text);
  if (!to) return null;
  // Where the part that differs starts: after 0x, or the gs1. of every private address on Stellar.
  const at = kind === 'stellar-private' ? 4 : kind === 'evm' || kind.startsWith('starknet') ? 2 : 0;
  const ends = (a: string) => `${a.slice(at, at + 4)}${a.slice(-4)}`.toLowerCase();
  const near = known.filter((k) => k.kind === kind).map((k) => payeeAddress(kind, k.to));
  if (near.includes(to)) return null;
  // A Starknet address may start with zeros, which most of them share.
  return near.find((a): a is string => a !== null && ends(a) === ends(to)) ?? null;
}

export const cleanName = (name: string) => name.replace(/\s+/g, ' ').trim();

/** Why a name can't be used, in words, or null. */
export function nameProblem(name: string, saved: readonly SavedPayee[], kind: PayeeKind, to: string): string | null {
  const n = cleanName(name);
  if (!n) return 'Give it a name.';
  if (n.length > MAX_NAME) return `Keep it to ${MAX_NAME} characters.`;
  if (saved.some((s) => s.name.toLowerCase() === n.toLowerCase() && s.kind === kind && !samePayee(kind, s.to, to))) return 'You already use that name for another address.';
  return null;
}

/** The list with `to` saved as `name`: newest first, one entry per address. */
export function withPayee(list: readonly SavedPayee[], kind: PayeeKind, text: string, name: string, at: number): SavedPayee[] {
  const to = payeeAddress(kind, text);
  if (!to) throw new Error("That address doesn't check out. Copy it again.");
  const wrong = nameProblem(name, list, kind, to);
  if (wrong) throw new Error(wrong);
  const rest = list.filter((s) => !(s.kind === kind && s.to === to));
  if (rest.length >= MAX_SAVED) throw new Error(`You can save ${MAX_SAVED} addresses. Remove one in Settings, People.`);
  return [{ kind, to, name: cleanName(name), at }, ...rest];
}

export const withoutPayee = (list: readonly SavedPayee[], kind: PayeeKind, to: string): SavedPayee[] => list.filter((s) => !(s.kind === kind && samePayee(kind, s.to, to)));

/** One entry as kept or as the backup has it, or null when it no longer reads as an address of its kind: never offered. */
export function readPayee(v: unknown): SavedPayee | null {
  const x = v as Partial<SavedPayee> | null;
  if (!x || typeof x.name !== 'string' || !cleanName(x.name) || typeof x.to !== 'string' || typeof x.at !== 'number') return null;
  const kind = PAYEE_KINDS.find((k) => k === x.kind);
  if (!kind || payeeAddress(kind, x.to) !== x.to) return null;
  return { kind, to: x.to, name: cleanName(x.name).slice(0, MAX_NAME), at: x.at, ...(typeof x.filed === 'string' ? { filed: x.filed } : {}) };
}

export function encodeBook(book: PayeeBook): Uint8Array {
  return new Uint8Array(Buffer.from(JSON.stringify({ v: 1, ...book }), 'utf8'));
}

/** What was kept; anything malformed is left out. */
export function decodeBook(raw: Uint8Array | null): PayeeBook {
  const book: PayeeBook = { list: [], removed: [] };
  if (!raw) return book;
  try {
    const p = JSON.parse(Buffer.from(raw).toString('utf8')) as { v?: unknown; list?: unknown; removed?: unknown };
    if (p?.v !== 1 || !Array.isArray(p.list)) return book;
    book.list = p.list.map(readPayee).filter((x): x is SavedPayee => x !== null).slice(0, MAX_SAVED);
    for (const r of (Array.isArray(p.removed) ? p.removed : []) as Partial<RemovedPayee>[]) {
      const kind = PAYEE_KINDS.find((k) => k === r?.kind);
      if (kind && typeof r.to === 'string' && typeof r.at === 'number') book.removed.push({ kind, to: r.to, at: r.at, ...(typeof r.filed === 'string' ? { filed: r.filed } : {}) });
    }
  } catch {
    // Unreadable: nothing is offered from it.
  }
  return book;
}

const sameEntry = (a: { kind: PayeeKind; to: string }, b: { kind: PayeeKind; to: string }) => a.kind === b.kind && a.to === b.to;

/**
 * The saved addresses of each signed-in account. One change at a time, each read
 * from what is kept; a change that alters nothing (the same book back) writes nothing.
 */
export function savedPayeesIn(store: (owner: string) => KeyStore) {
  let turn: Promise<unknown> = Promise.resolve();
  const change = (owner: string, f: (book: PayeeBook) => PayeeBook): Promise<PayeeBook> => {
    const run = turn.then(async () => {
      const book = decodeBook(await store(owner).get());
      const next = f(book);
      if (next !== book) await store(owner).set(encodeBook(next));
      return next;
    });
    turn = run.catch(() => {});
    return run;
  };
  return {
    /** Changes the whole book: what ./payeesBackup takes in from the backup and marks as filed there. */
    change,
    get: async (owner: string) => (await change(owner, (b) => b)).list,
    save: async (owner: string, kind: PayeeKind, to: string, name: string, at: number) =>
      (
        await change(owner, (b) => {
          const list = withPayee(b.list, kind, to, name, at);
          return { list, removed: b.removed.filter((r) => !sameEntry(r, list[0]!)) };
        })
      ).list,
    remove: async (owner: string, kind: PayeeKind, to: string, at: number) =>
      (
        await change(owner, (b) => {
          const list = withoutPayee(b.list, kind, to);
          const gone = b.list.filter((s) => !list.includes(s)).map((s) => ({ kind: s.kind, to: s.to, at }));
          if (!gone.length) return b;
          return { list, removed: [...gone, ...b.removed.filter((r) => !gone.some((g) => sameEntry(g, r)))].slice(0, MAX_REMOVED) };
        })
      ).list,
    clear: (owner: string) => store(owner).clear(),
  };
}
