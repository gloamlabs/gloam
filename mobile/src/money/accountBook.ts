/**
 * What an account has besides its money: the wallet's name and face, the people
 * saved, and the payroll team with its approvers, payday and finished paydays.
 * A second phone, or a new one, has them after signing in.
 *
 * Kept as a copy of its own beside the recovery backup, never inside it. The web
 * writes that backup whole, from what a browser holds, and would drop this; and
 * nothing here may ever crowd out, or put at risk, what holds money. The copy's
 * id, write token and key come from the backup's key, so whoever opens the one
 * opens the other, and the server can read neither or tell whose they are.
 *
 * Two phones may both change it. Each remembers the copy it last agreed with
 * (`base`), so what changed here and what changed there are both kept: added is
 * added, removed is removed, and only the same thing changed on both has to be
 * decided. What this phone can't read (a key lost when it was restored) counts as
 * not known, never as emptied.
 *
 * A payday that isn't over stays on its own phone: carried on from two, someone
 * could be paid twice. Checked by scripts/selftest-account-book.mts.
 */
import { gcm } from '@noble/ciphers/aes.js';
import { hkdf } from '@noble/hashes/hkdf';
import { sha256 } from '@noble/hashes/sha2';
import { deflateSync, inflateSync, strFromU8, strToU8 } from 'fflate';

import { recoveryServer, type BackupServer } from './backupWrite';
import { sameDays, type PaydayCalendar } from './paydayCalendar';
import { finished, KEEP_PAYDAYS, slim, type PayrollKept, type PayrollPerson, type Team } from './payrollBook';
import { MAX_PAID, MAX_PEOPLE, type PeopleBook } from './peopleStore';
import type { RecoveryKeys } from './recovery';
import { fromB64, randomBytes, toB64 } from './vault/seal';

/** `n` is the version it was saved as, sealed with the rest: an old copy can't be passed off as a newer one. */
export type AccountBook = { v: 1; n?: number; name?: string; face?: string; people?: PeopleBook; payroll?: PayrollKept };

// ------------------------------------------------------------------ the copy

const enc = new TextEncoder();
const SALT = enc.encode('gloam/account-book/v1');
const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

/** Where this account's copy is filed, and what opens it: from the backup's own key, so there is nothing more to keep. */
export function bookKeys(backup: Pick<RecoveryKeys, 'key'>): RecoveryKeys {
  const derive = (info: string) => hkdf(sha256, backup.key, SALT, enc.encode(info), 32);
  return { id: toHex(derive('book id')), write: toHex(derive('write token')), key: derive('book key') };
}

/** Text as sealed: base64 of IV(12) | AES-256-GCM(deflate(JSON)), AAD = the id. */
export function sealBook(keys: RecoveryKeys, book: AccountBook): string {
  const iv = randomBytes(12);
  const ct = gcm(keys.key, iv, enc.encode(keys.id)).encrypt(deflateSync(strToU8(JSON.stringify(book))));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return toB64(out);
}
export function openBook(keys: RecoveryKeys, sealed: string): AccountBook {
  const raw = fromB64(sealed);
  const book = JSON.parse(strFromU8(inflateSync(gcm(keys.key, raw.slice(0, 12), enc.encode(keys.id)).decrypt(raw.slice(12))))) as AccountBook;
  // A later app's copy: left alone, never written over by this one.
  if (book?.v !== 1) throw new Error('This copy is from a newer version of the app.');
  return book;
}

/** The server takes 512,000 characters. The oldest paydays make room; nothing else is ever left out. */
const ROOM = 480_000;
export function fitted(keys: RecoveryKeys, book: AccountBook, room = ROOM): { book: AccountBook; sealed: string } {
  for (let b = book; ; ) {
    const sealed = sealBook(keys, b);
    const paydays = b.payroll?.paydays ?? [];
    if (sealed.length <= room) return { book: b, sealed };
    if (!paydays.length) throw new Error('This is too much to keep a copy of.');
    b = { ...b, payroll: { ...b.payroll, paydays: paydays.slice(0, Math.floor(paydays.length * 0.75)) } };
  }
}

// ------------------------------------------------------------------ putting two together

/** One value written one way, so the same is the same whatever order it was put together in. */
function text(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(text).join(',')}]`;
  if (v && typeof v === 'object')
    return `{${Object.entries(v)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([k, x]) => `${JSON.stringify(k)}:${text(x)}`)
      .join(',')}}`;
  return JSON.stringify(v) ?? 'null';
}
/** Whether two are the same, field by field. */
export const alike = (a: unknown, b: unknown) => a === b || text(a) === text(b);

/** What changed since `base`, here or there. Changed on both: `both` says which. */
function either<T>(base: T | undefined, here: T | undefined, there: T | undefined, both: (here: T | undefined, there: T | undefined) => T | undefined = (a, b) => a ?? b): T | undefined {
  if (alike(here, there) || alike(there, base)) return here;
  if (alike(here, base)) return there;
  return both(here, there);
}

/** Two lists of things with a name of their own. Added on either side is in, removed on either is out, unless the other changed it since. */
function lists<T>(base: readonly T[], here: readonly T[], there: readonly T[], id: (x: T) => string): T[] {
  if (alike(here, base)) return [...there];
  if (alike(there, base)) return [...here];
  const by = (l: readonly T[]) => new Map(l.map((x) => [id(x), x]));
  const [was, mine, theirs] = [by(base), by(here), by(there)];
  const stays = (x: T) => !was.has(id(x)) || !alike(was.get(id(x)), x);
  return [
    ...here.filter((x) => theirs.has(id(x)) || stays(x)).map((x) => (theirs.has(id(x)) ? either(was.get(id(x)), x, theirs.get(id(x)))! : x)),
    ...there.filter((x) => !mine.has(id(x)) && stays(x)),
  ];
}

const NOBODY: PeopleBook = { saved: [], paid: [] };
/** `here` is null when this phone can't tell. An address once paid is never forgotten: it is what a changed @name is caught by. */
export function mergePeople(base: PeopleBook | undefined, here: PeopleBook | null, there: PeopleBook | undefined): PeopleBook {
  const [b, t] = [base ?? NOBODY, there ?? NOBODY];
  const h = here ?? b;
  return {
    saved: lists(b.saved, h.saved, t.saved, (x) => x.toLowerCase()).slice(0, MAX_PEOPLE),
    paid: alike([...h.paid].sort(), [...t.paid].sort()) ? t.paid : [...new Set([...h.paid, ...t.paid])].slice(0, MAX_PAID),
  };
}

/** Never back: a payday paid on either phone is paid. */
function ticked(a: PaydayCalendar | undefined, ...others: (PaydayCalendar | undefined)[]): PaydayCalendar | undefined {
  if (!a) return a;
  const done = [a, ...others].filter((c): c is PaydayCalendar => Boolean(c && sameDays(c.cadence, a.cadence))).map((c) => c.paidThrough ?? '');
  const last = done.sort()[done.length - 1];
  return last && last !== a.paidThrough ? { ...a, paidThrough: last } : a;
}

const byId = (x: PayrollPerson) => x.id;
export function mergePayroll(base: PayrollKept | undefined, here: PayrollKept | null, there: PayrollKept | undefined): PayrollKept {
  const b = base ?? {};
  const t = there ?? {};
  const h = here ?? b;
  const people = lists(b.team?.people ?? [], h.team?.people ?? [], t.team?.people ?? [], byId);
  // Where the pay comes from goes by pair: a coin and its network.
  const from = either(pay(b.team), pay(h.team), pay(t.team));
  const paydays = new Map([...(t.paydays ?? []), ...(h.paydays ?? [])].filter((p) => finished(p.status)).map((p) => [p.id, slim(p)]));
  return {
    // What a later app adds there stays.
    ...t,
    team: people.length || from ? { people, ...from } : undefined,
    // Changed on both: the rule on record, so a second phone can't get round the day a change waits.
    policy: either(b.policy, h.policy, t.policy, (mine, theirs) => theirs ?? mine),
    books: either(b.books, h.books, t.books),
    calendar: ticked(either(b.calendar, h.calendar, t.calendar), h.calendar, t.calendar),
    paydays: paydays.size ? [...paydays.values()].sort((x, y) => y.createdAt - x.createdAt).slice(0, KEEP_PAYDAYS) : undefined,
  };
}
const pay = (t: Team | undefined) => (t?.chainId === undefined ? undefined : { chainId: t.chainId, symbol: t.symbol });

// ------------------------------------------------------------------ one round

/** What the phone holds now, and where what comes in is put. A part it can't read is null, and stays as the copy has it. */
export type BookPorts = {
  name: string | null;
  face: string | null;
  setName: (name: string) => void;
  setFace: (face: string) => void;
  people: { read: () => Promise<PeopleBook | null>; put: (f: (now: PeopleBook | null) => PeopleBook) => Promise<unknown> };
  payroll: { read: () => Promise<PayrollKept | null>; put: (f: (now: PayrollKept | null) => PayrollKept) => Promise<unknown> };
};
/** Where a phone keeps the copy it last agreed with, still sealed, per account. */
export const bookSlot = (owner: string) => `gloam.account-book.v1:${owner.toLowerCase()}`;

export type BookMemory = { get: () => Promise<string | null>; set: (value: string) => Promise<void> };
type Held = { n: number; c: string };

const EMPTY: AccountBook = { v: 1 };
const nothingIn = (b: AccountBook) => !b.name && !b.face && !b.people?.saved.length && !b.people?.paid.length && !Object.values(b.payroll ?? {}).some((x) => x !== undefined);
/** Whether two say the same, whichever version each was saved as. */
const says = (a: AccountBook, b: AccountBook) => alike({ ...a, n: undefined }, { ...b, n: undefined });

async function remembered(keys: RecoveryKeys, memory: BookMemory): Promise<{ held: Held | null; book: AccountBook }> {
  try {
    const held = JSON.parse((await memory.get()) ?? 'null') as Held | null;
    if (held) return { held, book: openBook(keys, held.c) };
  } catch {
    // Another account's or another backup's: nothing agreed yet, so both sides are kept whole.
  }
  return { held: null, book: EMPTY };
}

/**
 * Reads the copy, puts it together with what the phone holds, keeps the result
 * here first and then there. Again from the start when another phone saved in
 * between. Throws when it couldn't be read or saved: nothing is lost, the next
 * round does the same. `still` is asked before anything is kept, here or there:
 * once the account was signed out or deleted, nothing of it is written again.
 */
export async function syncBook(p: { keys: Pick<RecoveryKeys, 'key'>; memory: BookMemory; ports: BookPorts; server?: BackupServer; still?: () => boolean }): Promise<void> {
  const { memory, ports, server = recoveryServer } = p;
  const mustStill = () => {
    if (p.still && !p.still()) throw new Error('Account changed');
  };
  const keys = bookKeys(p.keys);
  for (let attempt = 0; attempt < 3; attempt++) {
    const last = await remembered(keys, memory);
    const remote = await server.get(keys.id);
    // Gone from the server: what was agreed no longer is, so everything here goes back up.
    const was = remote ? last.book : EMPTY;
    let there = EMPTY;
    let known = false;
    if (remote) {
      known = remote.c === last.held?.c;
      const got = known ? last.book : openBook(keys, remote.c);
      if (got.n !== undefined && got.n !== remote.n) throw new Error('This copy is not the one it says it is.');
      // Older than the one this phone knows: that one stands, and goes up again below.
      there = !known && last.held && remote.n <= last.held.n ? last.book : got;
    }

    const [people, payroll] = [await ports.people.read(), await ports.payroll.read()];
    const name = either(was.name, ports.name ?? was.name, there.name);
    const face = either(was.face, ports.face ?? was.face, there.face);
    const withPeople = (now: PeopleBook | null) => mergePeople(was.people, now, there.people);
    const withPayroll = (now: PayrollKept | null) => mergePayroll(was.payroll, now, there.payroll);

    mustStill();
    // Here first: once it is up there, this phone must have it too.
    if (name && name !== ports.name) ports.setName(name);
    if (face && face !== ports.face) ports.setFace(face);
    if (!alike(withPeople(people), people ?? NOBODY)) await ports.people.put(withPeople);
    if (!alike(withPayroll(payroll), payroll ?? {})) await ports.payroll.put(withPayroll);

    const n = Math.max(remote?.n ?? 0, last.held?.n ?? 0) + 1;
    const { book, sealed } = fitted(keys, { ...there, v: 1, n, name, face, people: withPeople(people), payroll: withPayroll(payroll) });
    if (!remote && nothingIn(book)) return;
    if (remote && says(book, there) && (known || there !== last.book)) {
      if (!known) await memory.set(JSON.stringify({ n: remote.n, c: remote.c } satisfies Held));
      return;
    }
    mustStill();
    const res = await server.put({ id: keys.id, write: keys.write, c: sealed, n, v: 2 });
    if (res.status >= 200 && res.status < 300) {
      mustStill();
      return memory.set(JSON.stringify({ n, c: sealed } satisfies Held));
    }
    if (res.status !== 409) throw new Error(`The backup service answered ${res.status}`);
  }
  throw new Error('The copy kept changing while saving.');
}
