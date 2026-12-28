/**
 * People saved to pay again (an @name or a full Gloam address each), and which
 * Gloam addresses this account has paid, so a name that now points at another
 * address is called out. Kept per signed-in account in the Keychain or Keystore
 * (walletKeyStore peopleStore): who someone pays is as private as what they
 * hold. Signing out hides them; signing back in brings them back.
 *
 * An address paid is kept as a short hash only: all it is for is telling whether
 * one seen again is the same. Pure rules, checked by scripts/selftest-people.mts.
 */
import { sha256 } from '@noble/hashes/sha2';
import { Buffer } from 'buffer';

import type { KeyStore } from './vault/keyStore';

export type PeopleBook = { saved: string[]; paid: string[] };
export const NO_PEOPLE: PeopleBook = { saved: [], paid: [] };

/** Enough to recognise everyone you pay; the oldest drop off. */
export const MAX_PAID = 300;
export const MAX_PEOPLE = 100;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const PAID = /^[0-9a-f]{32}$/;

/** How a Gloam address paid is remembered. */
export const paidMark = (tag: string) => Buffer.from(sha256(new Uint8Array(Buffer.from(tag, 'utf8')))).toString('hex').slice(0, 32);

export const hasPerson = (b: PeopleBook, to: string) => b.saved.some((x) => same(x, to));
export const withPerson = (b: PeopleBook, to: string): PeopleBook => (hasPerson(b, to) ? b : { ...b, saved: [to, ...b.saved].slice(0, MAX_PEOPLE) });
export const withoutPerson = (b: PeopleBook, to: string): PeopleBook => (hasPerson(b, to) ? { ...b, saved: b.saved.filter((x) => !same(x, to)) } : b);
export const paidBefore = (b: PeopleBook, tag: string) => b.paid.includes(paidMark(tag));
export const withPaid = (b: PeopleBook, tag: string): PeopleBook => (paidBefore(b, tag) ? b : { ...b, paid: [paidMark(tag), ...b.paid].slice(0, MAX_PAID) });

const texts = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.length > 0) : []);

/** The book with the lists the app kept before (whole addresses, for whoever was signed in) added after what is here. */
export function withEarlier(b: PeopleBook, saved: unknown, paid: unknown): PeopleBook {
  let next = b;
  for (const to of texts(saved)) if (!hasPerson(next, to)) next = { ...next, saved: [...next.saved, to].slice(0, MAX_PEOPLE) };
  for (const tag of texts(paid)) if (!paidBefore(next, tag)) next = { ...next, paid: [...next.paid, paidMark(tag)].slice(0, MAX_PAID) };
  return next;
}

export const encodePeople = (b: PeopleBook) => new Uint8Array(Buffer.from(JSON.stringify({ v: 1, ...b }), 'utf8'));

/** What was kept; anything malformed is left out. */
export const decodePeople = (raw: Uint8Array | null): PeopleBook => readable(raw) ?? NO_PEOPLE;
function readable(raw: Uint8Array | null): PeopleBook | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(Buffer.from(raw).toString('utf8')) as { v?: unknown; saved?: unknown; paid?: unknown };
    if (p?.v !== 1) return null;
    return { saved: texts(p.saved).slice(0, MAX_PEOPLE), paid: texts(p.paid).filter((x) => PAID.test(x)).slice(0, MAX_PAID) };
  } catch {
    return null;
  }
}

/** Each account's own. One change at a time, each read from what is kept; one that alters nothing (the same book back) writes nothing. */
export function peopleIn(store: (owner: string) => KeyStore) {
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(job: () => Promise<T>): Promise<T> => {
    const run = turn.then(job);
    turn = run.catch(() => {});
    return run;
  };
  return {
    change: (owner: string, f: (b: PeopleBook) => PeopleBook): Promise<PeopleBook> =>
      inTurn(async () => {
        const b = decodePeople(await store(owner).get());
        const next = f(b);
        if (next !== b) await store(owner).set(encodePeople(next));
        return next;
      }),
    /** Null when nothing was ever kept here, or it can't be read: not the same as an empty list (./accountBook). */
    read: (owner: string): Promise<PeopleBook | null> => inTurn(async () => readable(await store(owner).get())),
    /** The same, given and put back whole. */
    put: (owner: string, f: (b: PeopleBook | null) => PeopleBook): Promise<PeopleBook> =>
      inTurn(async () => {
        const next = f(readable(await store(owner).get()));
        await store(owner).set(encodePeople(next));
        return next;
      }),
    clear: (owner: string) => store(owner).clear(),
  };
}
