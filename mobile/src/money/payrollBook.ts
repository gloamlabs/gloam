/**
 * The team a person pays and their paydays, on this phone only: sealed at rest
 * under a key of its own in the Keychain or Keystore, per account. Who works for
 * someone and what they earn is as private as the money itself.
 *
 * A payday is written down before anything in it is paid and after every step
 * (./payroll). It never holds a proof or a note: those are in the payments
 * journal (./paymentRuns), which says what really went out.
 */
import { gcm } from '@noble/ciphers/aes.js';
import { Buffer } from 'buffer';

import { withPaid, type PaydayCalendar } from './paydayCalendar';
import type { RunGas } from './payrollGas';
import { changePolicy, type ApprovalPolicy, type Approver, type RunApproval } from './payrollApproval';
import type { KeyStore } from './vault/keyStore';
import type { BlobStore } from './vault/notes';
import { fromB64, randomBytes, toB64 } from './vault/seal';

export type PayrollPerson = {
  id: string;
  name: string;
  /** Their @name, Gloam address or, for a team paid from Solana or Starknet, their address there. Empty: they are paid with a claim link. */
  to: string;
  /** What they get each time, as typed ("1400.50"). */
  amount: string;
  /** Goes with their payment, for their eyes only. */
  note?: string;
};
export type Team = {
  people: PayrollPerson[];
  /** Where the money comes from. Unset until it was picked. */
  chainId?: number;
  symbol?: string;
};
export const NO_TEAM: Team = { people: [] };

/**
 *  - waiting: nothing has been made for them yet
 *  - paying: a payment was started, and the journal says how far it got
 *  - paid: all of it is in the vault for them
 *  - left: left out, or the payday ended before their turn
 */
export type PayrollRowState = 'waiting' | 'paying' | 'paid' | 'left';
export type PayrollRow = {
  id: string;
  person: string;
  name: string;
  to: string;
  /** The address `to` stood for when this payday was approved. Not there for a claim link. */
  tag?: string;
  amountWei: string;
  note?: string;
  state: PayrollRowState;
  /** The journal's entry for this person. A new one only when the last can never land. */
  runId: string;
  /** Already in the vault for them from an entry that could not finish. */
  doneWei?: string;
  /** Left while their payment was on its way, and the phone lost the record of it (./vault/lostKey): only they can say. */
  unsure?: true;
  paidAt?: number;
  /** From Solana or Starknet: the one-time account of their claim link, which the account's own list keeps (./chains/moves). */
  linkTo?: string;
  /** From Starknet: that account is open, so it can be paid. */
  linkOpen?: number;
};
/**
 * The one transaction that is out, or about to be, on a chain of its own (./payrollChain): who is in it,
 * and what tells whether it landed. On Solana: the notes it spends, its blockhash and what was signed. On
 * Starknet: the notes it spends and makes, the block it was proven at, who gets what in it, and its fee.
 */
export type PayrollBatch = { rows: string[]; at: number; signature?: string } & (
  | { nullifiers: string[]; blockhash: string; message: string; spends?: undefined }
  | { spends: string[]; change: string[]; provedAt: number; pays: [to: string, amount: string][]; fee: string; /** Someone in it is paid for the first time. */ first?: true; nullifiers?: undefined }
);
export type PayrollStatus = 'running' | 'paused' | 'done' | 'ended';
export type Payroll = {
  v: 1;
  id: string;
  createdAt: number;
  chainId: number;
  pool: string;
  asset: string;
  symbol: string;
  decimals: number;
  rows: PayrollRow[];
  /** The order they are paid in: chosen so that the pieces the money is in cover everyone. */
  order: string[];
  status: PayrollStatus;
  /** Why it is paused, in words for the person. */
  why?: string;
  /** The day of the calendar it is for (./paydayCalendar). None: an extra one. */
  covers?: string;
  /** Sent to a second person to approve: the salt of that request, and their answer once it is back. */
  approval?: { title: string; salt: `0x${string}`; askedAt: number; reply?: RunApproval };
  /** From a vault: what its gas comes to, paid to Gloam before anyone is paid (./payrollGas). None on one that began before paydays paid it. */
  gas?: RunGas;
  /** Paid from a private account on its own chain (./payrollChain), not from a vault. */
  account?: { chain: 'solana' | 'starknet'; id: string; address: string };
  batch?: PayrollBatch;
  /** From Starknet: Gloam's fee for one transaction, as it was agreed to, and what they came to so far. */
  fee?: string;
  fees?: string;
  /** From Solana or Starknet: when the last one was handed over, since the relay takes so many a minute. */
  sentAt?: number;
};
/** What the list of paydays shows without opening each. */
export type PayrollHead = { id: string; createdAt: number; symbol: string; decimals: number; people: number; paid: number; totalWei: string; status: PayrollStatus };

export const finished = (s: PayrollStatus) => s === 'done' || s === 'ended';
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** What a payday is called wherever it needs a name. */
export function paydayTitle(createdAt: number): string {
  const d = new Date(createdAt);
  return `Payday, ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}
/** What a person really got: all of it, or the part that had landed before they were left out. */
export const wentOut = (r: Pick<PayrollRow, 'state' | 'amountWei' | 'doneWei'>): bigint => (r.state === 'paid' ? BigInt(r.amountWei) : r.state === 'left' ? BigInt(r.doneWei ?? '0') : 0n);
/**
 * Ends a payday whose payments this phone can no longer look up, so none is made
 * twice. Someone is marked as being paid before anything is made for them, so
 * whoever still waited was not paid; whoever was being paid may have been.
 */
export const endedUnsure = (p: Payroll): Payroll => ({
  ...p,
  status: 'ended',
  why: undefined,
  rows: p.rows.map((r) => (r.state === 'paying' ? { ...r, state: 'left', unsure: true } : r.state === 'waiting' ? { ...r, state: 'left' } : r)),
});
export function headOf(p: Payroll): PayrollHead {
  const paid = p.rows.filter((r) => r.state === 'paid');
  const counted = p.status === 'ended' ? paid : p.rows.filter((r) => r.state !== 'left');
  // Over: what went out. Before that: what it comes to.
  const total = finished(p.status) ? p.rows.reduce((s, r) => s + wentOut(r), 0n) : counted.reduce((s, r) => s + BigInt(r.amountWei), 0n);
  return { id: p.id, createdAt: p.createdAt, symbol: p.symbol, decimals: p.decimals, people: counted.length, paid: paid.length, totalWei: total.toString(), status: p.status };
}

/** The saved list is there and its key is not (a phone restored from a copy). Nothing here can open it. */
export class PayrollGone extends Error {
  constructor() {
    super("This phone can't open the team saved here before.");
    this.name = 'PayrollGone';
  }
}

/** What of it another phone gets too (./accountBook): never a payday that isn't over. */
export type PayrollKept = { team?: Team; policy?: ApprovalPolicy; books?: string; calendar?: PaydayCalendar; paydays?: Payroll[] };
/** What a copy keeps of its gas: how much was paid, never the keys and receipts that went with it. */
const slimGas = (g: RunGas | undefined): RunGas | undefined => (g?.status === 'paid' ? { amount: g.amount, status: 'paid' } : undefined);
/** A finished payday as a copy keeps it: who, how much and when, not the address each was sent to. */
export const slim = (p: Payroll): Payroll => ({ ...p, why: undefined, gas: slimGas(p.gas), account: undefined, batch: undefined, fee: undefined, sentAt: undefined, rows: p.rows.map((r) => ({ ...r, tag: undefined, linkTo: undefined, linkOpen: undefined })) });

export type PayrollBook = {
  account: string;
  /** For a copy: null when there is nothing here, or it can't be opened. */
  kept: () => Promise<PayrollKept | null>;
  /** The same, given and put back whole. What can't be opened makes way for what comes in. A payday kept here stays as it is. */
  takeIn: (f: (kept: PayrollKept | null) => PayrollKept) => Promise<void>;
  read: () => Promise<{ team: Team; heads: PayrollHead[]; policy: ApprovalPolicy | null; books: string | null; calendar: PaydayCalendar | null }>;
  /** When the team is paid. Null: whenever the person likes. */
  saveCalendar: (calendar: PaydayCalendar | null) => Promise<void>;
  /** How the file for the books was set last time (./payrollBooks), given as it is and kept as returned. */
  saveBooks: (next: (raw: string | null) => string) => Promise<void>;
  /** Who has to approve a payday: at once from nobody, else after the wait (./payrollApproval changePolicy). `next` is given the rule as it is, and null leaves it so. */
  saveApprovers: (next: (policy: ApprovalPolicy | null) => readonly Approver[] | null, now?: number) => Promise<void>;
  saveTeam: (team: Team) => Promise<void>;
  get: (id: string) => Promise<Payroll | null>;
  /** The whole payday, in place of what was kept. */
  put: (p: Payroll) => Promise<void>;
  /** The payday that isn't finished, or one that finished just as the app closed and nobody has seen. */
  current: () => Promise<Payroll | null>;
  /** Starts an empty list, only when the old one can't be opened. */
  startOver: () => Promise<void>;
};

const HEX32 = /^[0-9a-f]{32}$/;
/** Finished paydays kept on the phone; the oldest go. An unfinished one always stays. */
export const KEEP_PAYDAYS = 36;

/** Where an account's team is kept; its paydays are under the same name with their id. */
export const payrollSlot = (owner: string) => `gloam.payroll.v1:${owner.toLowerCase()}`;

const queues = new Map<string, Promise<unknown>>();
function serial<T>(slot: string, job: () => Promise<T>): Promise<T> {
  const result = (queues.get(slot) ?? Promise.resolve()).then(job, job);
  queues.set(slot, result.catch(() => undefined));
  return result;
}

export function createPayrollBook(owner: string, keys: KeyStore, blobs: BlobStore): PayrollBook {
  const account = owner.toLowerCase();
  const slot = payrollSlot(account);
  const paydaySlot = (id: string) => {
    if (!HEX32.test(id)) throw new Error('Unknown payday');
    return `${slot}:${id}`;
  };
  const aad = (at: string) => new TextEncoder().encode(at);

  async function open<T>(at: string): Promise<T | null> {
    const blob = await blobs.get(at);
    if (!blob) return null;
    const key = await keys.get();
    if (!key) throw new PayrollGone();
    const raw = fromB64(blob);
    return JSON.parse(Buffer.from(gcm(key, raw.slice(0, 12), aad(at)).decrypt(raw.slice(12))).toString('utf8')) as T;
  }
  async function seal(at: string, value: unknown): Promise<void> {
    let key = await keys.get();
    if (!key) {
      // Never a new key over a list the old one sealed.
      if (await blobs.get(slot)) throw new PayrollGone();
      key = randomBytes(32);
      await keys.set(key);
    }
    const iv = randomBytes(12);
    const ct = gcm(key, iv, aad(at)).encrypt(new TextEncoder().encode(JSON.stringify(value)));
    const bytes = new Uint8Array(iv.length + ct.length);
    bytes.set(iv);
    bytes.set(ct, iv.length);
    await blobs.set(at, toB64(bytes));
  }
  type Front = { v: 1; team: Team; heads: PayrollHead[]; policy?: ApprovalPolicy; books?: string; calendar?: PaydayCalendar };
  /** A payday that is over ticks its day off the calendar, unless nobody was paid in it. */
  const ticked = (f: Front, p: Payroll): Front => (f.calendar && p.covers && finished(p.status) && p.rows.some((r) => wentOut(r) > 0n) ? { ...f, calendar: withPaid(f.calendar, p.covers) } : f);
  const front = async (): Promise<Front> => {
    const f = await open<Front>(slot);
    if (!f) return { v: 1, team: NO_TEAM, heads: [] };
    if (f.v !== 1 || !Array.isArray(f.team?.people) || !Array.isArray(f.heads)) throw new Error("The saved team isn't readable by this version of the app.");
    return f;
  };

  const keptNow = async (): Promise<{ front: Front | null; kept: PayrollKept | null; gone: boolean }> => {
    try {
      if (!(await blobs.get(slot))) return { front: null, kept: null, gone: false };
      const f = await front();
      const paydays: Payroll[] = [];
      for (const h of f.heads.filter((x) => finished(x.status))) {
        const p = await open<Payroll>(paydaySlot(h.id));
        if (p?.v === 1 && Array.isArray(p.rows) && finished(p.status)) paydays.push(slim(p));
      }
      const someone = f.team.people.length > 0 || f.team.chainId !== undefined;
      return { front: f, kept: { team: someone ? f.team : undefined, policy: f.policy, books: f.books, calendar: f.calendar, paydays: paydays.length ? paydays : undefined }, gone: false };
    } catch (e) {
      if (e instanceof PayrollGone) return { front: null, kept: null, gone: true };
      throw e;
    }
  };

  return {
    account,
    kept: () => serial(slot, async () => (await keptNow()).kept),
    takeIn: (f) =>
      serial(slot, async () => {
        const was = await keptNow();
        const next = f(was.kept);
        if (!Object.values(next).some((x) => x !== undefined)) return;
        // Sealed under a key that is gone: nobody can open it again.
        if (was.gone) await blobs.remove(slot);
        const heads = was.front?.heads ?? [];
        const fresh = (next.paydays ?? []).filter((p) => HEX32.test(p.id) && !heads.some((h) => h.id === p.id));
        for (const p of fresh) await seal(paydaySlot(p.id), p);
        const all = [...heads, ...fresh.map(headOf)].sort((a, b) => b.createdAt - a.createdAt);
        const old = all.filter((h) => finished(h.status)).slice(KEEP_PAYDAYS);
        await seal(slot, { v: 1, team: next.team ?? NO_TEAM, policy: next.policy, books: next.books, calendar: next.calendar, heads: all.filter((h) => !old.includes(h)) } satisfies Front);
        for (const h of old) await blobs.remove(paydaySlot(h.id)).catch(() => undefined);
      }),
    read: () =>
      serial(slot, async () => {
        const f = await front();
        return { team: f.team, heads: f.heads, policy: f.policy ?? null, books: f.books ?? null, calendar: f.calendar ?? null };
      }),
    saveCalendar: (calendar) => serial(slot, async () => seal(slot, { ...(await front()), calendar: calendar ?? undefined })),
    saveBooks: (next) =>
      serial(slot, async () => {
        const f = await front();
        await seal(slot, { ...f, books: next(f.books ?? null) });
      }),
    saveApprovers: (next, now = Date.now()) =>
      serial(slot, async () => {
        const f = await front();
        const list = next(f.policy ?? null);
        if (list) await seal(slot, { ...f, policy: changePolicy(f.policy, list, now) });
      }),
    saveTeam: (team) => serial(slot, async () => seal(slot, { ...(await front()), team })),
    get: (id) =>
      serial(slot, async () => {
        const p = await open<Payroll>(paydaySlot(id));
        if (p && (p.v !== 1 || p.id !== id || !Array.isArray(p.rows))) throw new Error("This payday isn't readable by this version of the app.");
        return p;
      }),
    put: (p) =>
      serial(slot, async () => {
        const kept = await front();
        // The payday first, then the list that points at it and the day it was for.
        await seal(paydaySlot(p.id), p);
        const f = ticked(kept, p);
        const head = headOf(p);
        const was = f.heads.find((h) => h.id === p.id);
        if (was && JSON.stringify(was) === JSON.stringify(head) && f.calendar === kept.calendar) return;
        const all = was ? f.heads.map((h) => (h.id === p.id ? head : h)) : [head, ...f.heads];
        const old = all.filter((h) => finished(h.status)).slice(KEEP_PAYDAYS);
        await seal(slot, { ...f, heads: all.filter((h) => !old.includes(h)) });
        for (const h of old) await blobs.remove(paydaySlot(h.id)).catch(() => undefined);
      }),
    current: () =>
      serial(slot, async () => {
        const f = await front();
        for (const h of f.heads.filter((x) => !finished(x.status))) {
          const p = await open<Payroll>(paydaySlot(h.id));
          if (p && !finished(p.status)) return p;
          // The payday is written before the list: closed in between, the list is behind. Put right here, or no other could start.
          await seal(slot, { ...(p ? ticked(f, p) : f), heads: p ? f.heads.map((x) => (x.id === h.id ? headOf(p) : x)) : f.heads.filter((x) => x.id !== h.id) });
          return p;
        }
        return null;
      }),
    startOver: () =>
      serial(slot, async () => {
        try {
          await front();
          return;
        } catch (e) {
          if (!(e instanceof PayrollGone)) throw e;
        }
        await blobs.remove(slot);
      }),
  };
}
