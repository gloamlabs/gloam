/**
 * What the private balance came to when it was last read whole, so the app opens
 * on a number and not on an empty space. Dollars per network and nothing else: no
 * note, no address, nothing that can be spent. It is kept per account in the
 * Keychain or Keystore (walletKeyStore lastBalanceStore), only for showing, and
 * always shown with when it is from: every payment still waits for the real read.
 *
 * Pure rules, checked by scripts/selftest-last-balance.mts.
 */
import { Buffer } from 'buffer';

import type { KeyStore } from './vault/keyStore';

/** `nets`: cents per network, those that hold something. */
export type LastBalance = { at: number; nets: Record<string, number> };

/** The same money is written again only after this long, so a later open says a later time. */
export const KEEP_AGAIN_MS = 5 * 60_000;
const MAX_NETS = 32;

export function lastOf(rows: readonly { network: string; usd: number }[], at: number): LastBalance {
  const sums = new Map<string, number>();
  for (const r of rows) if (Number.isFinite(r.usd) && r.usd > 0) sums.set(r.network, (sums.get(r.network) ?? 0) + r.usd);
  const nets: Record<string, number> = {};
  for (const [net, usd] of sums) if (Math.round(usd * 100) > 0) nets[net] = Math.round(usd * 100);
  return { at, nets };
}

const sameMoney = (a: LastBalance, b: LastBalance) => {
  const nets = Object.keys(a.nets);
  return nets.length === Object.keys(b.nets).length && nets.every((n) => a.nets[n] === b.nets[n]);
};
/** Whether `next` is worth writing over what is kept. */
export const worthKeeping = (was: LastBalance | null, next: LastBalance) => !was || !sameMoney(was, next) || next.at - was.at >= KEEP_AGAIN_MS;

/**
 * What to show in place of a balance that isn't read yet, or null to show what is.
 * `net` is the network in view, or null for all of them. `reading` are the networks
 * of their own (Solana, Starknet) still being read once the vaults are: the total
 * would dip without them, so the last one stays until they are in. Never a zero.
 */
export function whileReading(last: LastBalance | null, view: { net: string | null; ready: boolean; reading: readonly string[] }): { usd: number; at: number } | null {
  if (!last) return null;
  const here = (n: string) => view.net === null || n === view.net;
  if (view.ready && !view.reading.some((n) => here(n) && last.nets[n])) return null;
  const cents = Object.entries(last.nets).reduce((t, [n, c]) => (here(n) ? t + c : t), 0);
  return cents > 0 ? { usd: cents / 100, at: last.at } : null;
}

/** One run of the app, for one account: what to hold on to, and until when. */
export type Held = { owner: string | null; status: string; last: LastBalance | null; /** Nothing more is taken from what was kept. */ done: boolean; /** How often what was kept had to go. */ drops: number };
export const startHeld = (owner: string | null, status: string): Held => ({ owner, status, last: null, done: false, drops: 0 });
/** After each look at the account: `s` itself when nothing changed. */
export function stepHeld(s: Held, now: { owner: string | null; status: string; whole: boolean }): Held {
  if (s.owner !== now.owner) return startHeld(now.owner, now.status);
  if (s.status !== now.status) {
    // No wallet here any more, or another one being opened in its place: what was kept is not this one's.
    const gone = now.status === 'nobackup' || (s.status === 'ready' && now.status === 'opening');
    return { ...s, status: now.status, ...(gone ? { last: null, done: true, drops: s.drops + 1 } : {}) };
  }
  // Read whole: from here an old number never comes back over a newer one.
  return now.whole && !s.done ? { ...s, last: null, done: true } : s;
}

export const encodeLast = (b: LastBalance) => new Uint8Array(Buffer.from(JSON.stringify({ v: 1, ...b }), 'utf8'));
/** What was kept, or null: anything malformed, or from later than now, is not shown at all. */
export function decodeLast(raw: Uint8Array | null, now: number): LastBalance | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(Buffer.from(raw).toString('utf8')) as { v?: unknown; at?: unknown; nets?: unknown } | null;
    if (p?.v !== 1 || typeof p.at !== 'number' || !Number.isSafeInteger(p.at) || p.at <= 0 || p.at > now + 60_000) return null;
    if (!p.nets || typeof p.nets !== 'object' || Array.isArray(p.nets)) return null;
    const nets = Object.entries(p.nets);
    if (nets.length > MAX_NETS || !nets.every(([n, c]) => n.length > 0 && Number.isSafeInteger(c) && (c as number) > 0)) return null;
    return { at: p.at, nets: Object.fromEntries(nets) as Record<string, number> };
  } catch {
    return null;
  }
}

/** Each account's own, one change at a time: a clear asked for after a write is never undone by it. */
export function lastIn(store: (owner: string) => KeyStore) {
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(job: () => Promise<T>): Promise<T> => {
    const run = turn.then(job);
    turn = run.catch(() => {});
    return run;
  };
  return {
    get: (owner: string, now = Date.now()) => inTurn(async () => decodeLast(await store(owner).get(), now)),
    put: (owner: string, b: LastBalance) => inTurn(() => store(owner).set(encodeLast(b))),
    clear: (owner: string) => inTurn(() => store(owner).clear()),
  };
}
