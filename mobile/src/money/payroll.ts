/**
 * Payroll on the phone: a payday is one private payment after another, each
 * from the pieces the balance is in at that moment, since one person's change
 * pays the next. Everyone is paid once, whatever happens on the way:
 *
 *  - the payday is written down before anything in it is paid (./payrollBook),
 *    with the id its payment will have in the journal already chosen
 *  - the journal (./paymentRuns) keeps each payment whole, proof included,
 *    before it goes. Whatever is lost after that, the only thing ever sent
 *    again is that same payment, and the vault takes it once
 *  - a person gets a second payment only when the vault shows the first can
 *    never land (its balance went into something else), and then only for what
 *    has not reached them
 *  - an @name is looked up when the payday is approved and again each time it
 *    starts. One that points somewhere else by then stops it
 *  - its gas is paid first, once, and only at a price that was shown
 *    (./payrollGas)
 *  - with approvers set, a second person's signature over this very payday is
 *    checked before each new payment is made (./payrollApproval)
 *
 * All storage and network come in from outside: scripts/selftest-payroll.mts.
 */
import type { Address, PublicClient } from 'viem';

import { MULTI_SEND } from '@/data/flags';

import { spendable } from './balance';
import { MONEY_NETWORKS, type MoneyNetwork, type MoneyToken } from './config';
import { CHAIN_NETWORK, SOLANA_ID, STARKNET_ID } from './chains/assets';
import { solanaAddressProblem, starknetAddressProblem } from './chains/rules';
import { lookupName, nameFromPayInput, type NameRecord } from './names';
import { endSavedPayment, newRunId, planPrivateSend, resumeSavedPayment, savePayrollPayment, sentId } from './multiSend';
import { approversNow, checkRunApproval, newSalt, type ApprovalCheck, type ApprovalLine, type ApprovalPolicy, type ContractCheck, type RunShape } from './payrollApproval';
import { unfinished, type PaymentRun, type PaymentRunStore } from './paymentRuns';
import { payRunGas, withPass, type GasServer } from './payrollGas';
import { finished, paydayTitle, type Payroll, type PayrollBook, type PayrollPerson, type PayrollRow } from './payrollBook';
import { planMultiNotePayment } from './prover/multiNote.generated';
import { SpendRefused, classifyRecipient, needsSecuring, planLink, planSend, resolvePayee, show, type SpendDeps, type SpendEngine } from './spend';
import { randomBytes, type PhoneNote } from './vault/seal';

/** As many as a payday on the web. One at a time and a proof each, so a long one takes a while; it carries on where it stopped. */
export const PAYROLL_MAX = 200;
/** Names looked up at once: a long list would otherwise be a long wait. */
const AT_ONCE = 6;

const hex = (bytes: number) => Array.from(randomBytes(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
export const newPersonId = () => hex(8);
type ReadName = (name: string) => Promise<NameRecord | null | 'failed'>;

// ---------------------------------------------------------------- the team

/** An amount as typed, in the coin's smallest unit. Null when it isn't one above zero. */
export function weiOf(typed: string, decimals: number): bigint | null {
  const m = /^(\d{1,12})(?:\.(\d{0,6}))?$/.exec(typed.trim());
  if (!m) return null;
  const part = m[2] ?? '';
  if (part.length > decimals) return null;
  const v = BigInt(m[1] + part.padEnd(decimals, '0'));
  return v > 0n ? v : null;
}

/** Where a team can be paid besides the vaults: private accounts on their own chains. */
export type Place = 'solana' | 'starknet';
const PLACES: readonly Place[] = ['solana', 'starknet'];
export const placeName = (p: Place) => CHAIN_NETWORK[p];
export const placeId = (p: Place) => (p === 'solana' ? SOLANA_ID : STARKNET_ID);
export const placeAt = (chainId: number | undefined): Place | null => PLACES.find((p) => placeId(p) === chainId) ?? null;
/** The place this is written like an address of. That there is a private account at it is asked of that chain. */
export const placeOf = (to: string): Place | null => (solanaAddressProblem(to) === null ? 'solana' : starknetAddressProblem(to) === null ? 'starknet' : null);
/** The same person written two ways is the same: Starknet leaves zeros off the front, names come in capitals. */
export function payeeKey(to: string): string {
  const t = to.trim();
  const place = placeOf(t);
  return place === 'starknet' ? `0x${BigInt(t).toString(16)}` : place ? t : t.toLowerCase();
}

/** What a team is paid from: `only` that place, or a vault, with dollars in the places in `too`. */
export type PaidFrom = { only?: Place; too?: readonly Place[] };

/** What is wrong with where a person is paid, or null. A wallet address is refused: paying one would be public. */
export function payToProblem(to: string, from: PaidFrom = {}): string | null {
  const place = placeOf(to);
  if (from.only) return !to.trim() || place === from.only ? null : `This team is paid from ${placeName(from.only)}. Use their ${placeName(from.only)} address, or leave it empty to pay with a link.`;
  if (place) return from.too?.includes(place) ? null : `That is a ${placeName(place)} address, and you have no dollars there to pay it from. Use their @name or Gloam address, or leave it empty to pay with a link.`;
  const r = classifyRecipient(to);
  if (r.kind === 'address') return 'That is a public wallet, and paying it would show the amount. Use their @name or Gloam address, or leave it empty to pay with a link.';
  return r.kind === 'bad' ? r.why : null;
}

export function personProblem(p: Pick<PayrollPerson, 'name' | 'to' | 'amount'>): string | null {
  if (!p.name.trim()) return 'Give them a name you will recognise.';
  return payToProblem(p.to) ?? (weiOf(p.amount, 6) === null ? 'Enter an amount above zero.' : null);
}

// ---------------------------------------------------------------- what the balance covers

type Piece = { id: string; asset: string; amountWei: string };
export type PayOrder =
  | { ok: true; order: string[] }
  /** Not enough in all, by `shortWei`. */
  | { ok: false; shortWei: bigint }
  /** Enough in all, but in pieces too small for this person's payment, or for the network cost (null). */
  | { ok: false; shortWei: 0n; row: string | null };

/** The balance on one network and coin that a private payment may be made from. */
export const payrollNotes = (notes: PhoneNote[], net: MoneyNetwork, token: MoneyToken) =>
  notes.filter(
    (n) => n.chainId === net.chainId && n.pool.toLowerCase() === net.pool.toLowerCase() && n.asset.toLowerCase() === token.address.toLowerCase() && spendable(n) && !n.sweepPending && !needsSecuring(n),
  );

/**
 * Walks the payday through the balance before anything is paid: each payment
 * from the pieces it would use, its change kept for the next. In the order
 * given when that works, else links and the largest first, which leaves the
 * small ones to the change. The network cost comes off first, from the smallest
 * piece that covers it (./payrollGas).
 */
export function payOrder(rows: { id: string; amountWei: bigint; link: boolean }[], notes: readonly Piece[], asset: string, cost = 0n): PayOrder {
  const have = notes.reduce((s, n) => s + BigInt(n.amountWei), 0n);
  const need = rows.reduce((s, r) => s + r.amountWei, cost);
  if (need > have) return { ok: false, shortWei: need - have };
  let pieces: Piece[] = notes.map((n) => ({ id: n.id, asset: n.asset, amountWei: n.amountWei }));
  if (cost > 0n) {
    const from = pieces.filter((n) => BigInt(n.amountWei) >= cost).sort((a, b) => (BigInt(a.amountWei) < BigInt(b.amountWei) ? -1 : 1))[0];
    if (!from) return { ok: false, shortWei: 0n, row: null };
    const rest = BigInt(from.amountWei) - cost;
    pieces = [...pieces.filter((n) => n !== from), ...(rest > 0n ? [{ id: 'after-cost', asset, amountWei: rest.toString() }] : [])];
  }
  const stuckAt = (list: typeof rows): string | null => {
    let held: Piece[] = [...pieces];
    for (const [i, r] of list.entries()) {
      const plan = planMultiNotePayment(held, { asset, amount: r.amountWei, maxParts: r.link || !MULTI_SEND ? 1 : undefined });
      if (plan.kind !== 'single' && plan.kind !== 'multi') return r.id;
      const used = new Set(plan.parts.map((p) => p.noteId));
      held = held.filter((n) => !used.has(n.id));
      for (const p of plan.parts) if (p.change > 0n) held.push({ id: `change-${i}`, asset, amountWei: p.change.toString() });
    }
    return null;
  };
  const stuck = stuckAt(rows);
  if (stuck === null) return { ok: true, order: rows.map((r) => r.id) };
  const largest = [...rows].sort((a, b) => Number(b.link) - Number(a.link) || (a.amountWei === b.amountWei ? 0 : a.amountWei > b.amountWei ? -1 : 1));
  return stuckAt(largest) === null ? { ok: true, order: largest.map((r) => r.id) } : { ok: false, shortWei: 0n, row: stuck };
}

// ---------------------------------------------------------------- approving one

/** The Gloam address each person is paid at, by person id. Throws with their name when one can't be paid. */
export async function resolvePeople(people: PayrollPerson[], read: ReadName = lookupName): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const asked = people.map((p) => ({ p, r: classifyRecipient(p.to) })).filter((x) => x.r.kind !== 'empty');
  for (let i = 0; i < asked.length; i += AT_ONCE) {
    const batch = asked.slice(i, i + AT_ONCE);
    const got = await Promise.allSettled(batch.map(({ r }) => resolvePayee(r, read)));
    // The first that can't be paid, in the order of the list.
    for (const [j, g] of got.entries()) {
      if (g.status === 'rejected') throw new SpendRefused(`${batch[j].p.name}: ${g.reason instanceof Error ? g.reason.message : 'could not be checked'}`);
      out.set(batch[j].p.id, g.value.tag);
    }
  }
  return out;
}

/** A payday as approved: everyone in it, what they get and where. Nothing is made or sent. */
export function draftPayroll(p: { people: PayrollPerson[]; tags: Map<string, string>; net: MoneyNetwork; token: MoneyToken; notes: PhoneNote[]; now?: number; /** The day of the calendar it is for. */ covers?: string; /** What its gas comes to, as it was shown. */ cost?: string | null }): Payroll {
  if (!p.people.length) throw new SpendRefused('Add someone to pay first.');
  if (p.people.length > PAYROLL_MAX) throw new SpendRefused(`A payday takes up to ${PAYROLL_MAX} people.`);
  const rows = p.people.map((x): PayrollRow => {
    const wrong = personProblem(x);
    const wei = weiOf(x.amount, p.token.decimals);
    if (wrong || wei === null) throw new SpendRefused(`${x.name || 'One person'}: ${wrong ?? `${p.token.symbol} can't be split that finely.`}`);
    const to = x.to.trim();
    const tag = p.tags.get(x.id);
    if (to && !tag) throw new SpendRefused(`${x.name}: their Gloam address was not checked. Try again.`);
    return { id: hex(8), person: x.id, name: x.name.trim(), to, ...(tag ? { tag } : {}), amountWei: wei.toString(), ...(x.note?.trim() ? { note: x.note.trim() } : {}), state: 'waiting', runId: newRunId() };
  });
  const cost = BigInt(p.cost ?? '0');
  const plan = payOrder(rows.map((r) => ({ id: r.id, amountWei: BigInt(r.amountWei), link: !r.tag })), payrollNotes(p.notes, p.net, p.token), p.token.address, cost);
  if (!plan.ok) throw new SpendRefused(notCovered(plan, rows, p.net, p.token, cost));
  return { v: 1, id: hex(16), createdAt: p.now ?? Date.now(), chainId: p.net.chainId, pool: p.net.pool, asset: p.token.address, symbol: p.token.symbol, decimals: p.token.decimals, rows, order: plan.order, status: 'paused', ...(cost > 0n ? { gas: { amount: cost.toString(), status: 'due' as const } } : {}), ...(p.covers ? { covers: p.covers } : {}) };
}
/** Why the balance doesn't pay these people and the network cost. */
function notCovered(plan: Extract<PayOrder, { ok: false }>, rows: readonly { id: string; name: string }[], net: MoneyNetwork, token: MoneyToken, cost: bigint): string {
  if (!('row' in plan)) return `You are ${show(plan.shortWei, token)} short on ${net.name}${cost > 0n ? ', with the network cost' : ''}.`;
  return tooManyPieces(plan.row === null ? null : rows.find((r) => r.id === plan.row)!.name, token.symbol);
}
export const tooManyPieces = (name: string | null, symbol: string) => `Your ${symbol} is in too many small pieces to pay ${name ?? 'the network cost'} in one go. Send yourself a larger amount first${name ? ', or lower theirs' : ''}.`;

// ---------------------------------------------------------------- a second person

/** The payday as an approver signs it: everyone it was drawn up for, whoever was left out since. */
export function runShape(p: Payroll, payer: string): RunShape {
  return {
    id: p.id,
    title: p.approval?.title ?? 'Payday',
    employer: payer,
    chainId: p.chainId,
    pool: p.pool,
    asset: p.asset,
    rows: p.rows.map((r): ApprovalLine => {
      const name = nameFromPayInput(r.to);
      return { name: r.name, kind: r.tag ? 'gloam' : 'link', recipient: r.tag ?? '', amount: r.amountWei, ...(name ? { payName: name } : {}), ...(r.note ? { note: r.note } : {}) };
    }),
  };
}

/** Asks for an approval of this payday, or a fresh one: with a new salt, no earlier answer counts for it. */
export function askApproval(p: Payroll, now = Date.now()): Payroll {
  return { ...p, why: undefined, approval: { title: paydayTitle(p.createdAt), salt: newSalt(), askedAt: now } };
}

/** Whether this payday may pay now. Null: nobody has to approve it. */
export async function approvalOf(p: Payroll, payer: string, policy: ApprovalPolicy | null, d: { read?: ReadName; contractCheck?: ContractCheck; now?: number } = {}): Promise<ApprovalCheck | null> {
  const now = d.now ?? Date.now();
  const approvers = approversNow(policy, now);
  if (!approvers.length) return null;
  const read = d.read ?? lookupName;
  return checkRunApproval({
    run: runShape(p, payer),
    approval: p.approval?.reply ? { salt: p.approval.salt, reply: p.approval.reply } : undefined,
    approvers,
    now,
    contractCheck: d.contractCheck,
    readHolder: async (name) => {
      const r = await read(name);
      return r === 'failed' ? 'failed' : (r?.holder ?? null);
    },
  });
}

// ---------------------------------------------------------------- paying

export type PayrollStage = 'names' | 'cost' | 'proof' | 'sending' | 'checking';
export type PayrollDeps = {
  owner: Address;
  book: PayrollBook;
  runs: PaymentRunStore;
  engine: SpendEngine;
  currentAccount: () => string | null;
  /** Every note this account can use now, read fresh: the last person's change is among them. */
  notes: () => Promise<PhoneNote[]>;
  /** What a payment needs, allowed to use the balances its own journal entry holds. */
  spend: (runId: string) => SpendDeps;
  /** One payment action at a time on this account. Waits for its turn. */
  lock: <T>(job: () => Promise<T>) => Promise<T>;
  /** gloam.trade's price for the payday's gas, and its receipt (./payrollGas). Without it none is paid. */
  gas?: GasServer;
  /** Asked before each person. */
  shouldStop?: () => boolean;
  onChange?: (p: Payroll, now: { row: string; stage: PayrollStage } | null) => void;
  read?: ReadName;
  /** A smart wallet's approval, asked of its chain. */
  contractCheck?: ContractCheck;
  now?: () => number;
  spent?: (net: MoneyNetwork, notes: PhoneNote[]) => Promise<Set<string>>;
  client?: PublicClient;
  sleep?: (ms: number) => Promise<void>;
};

/** Stops here, with words for the person. Trying again at once would not help. */
class Pause extends Error {}
const ACCOUNT = 'The active account changed, so this payday was paused.';
const HELD = "One payment went out and the network hasn't confirmed it yet. It can only land once. Carry on in a minute to check it.";

const active = new Set<string>();
export const payrollRunning = (account: string) => active.has(account.toLowerCase());

/** The vault this payday was approved for, as this build knows it. */
function homeOf(p: Payroll): { net: MoneyNetwork; token: MoneyToken } {
  const net = MONEY_NETWORKS.find((n) => n.chainId === p.chainId && n.pool.toLowerCase() === p.pool.toLowerCase());
  const token = net && [...net.stables, ...net.priced].find((t) => t.address.toLowerCase() === p.asset.toLowerCase());
  if (!net || !token) throw new Pause('This payday was made for a vault this version of the app no longer pays from.');
  return { net, token };
}

const leftToPay = (r: PayrollRow) => BigInt(r.amountWei) - BigInt(r.doneWei ?? '0');
const landedWei = (run: PaymentRun) => run.parts.reduce((s, p) => (p.state === 'landed' ? s + BigInt(p.amountWei) : s), 0n);
const words = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong.');

/**
 * Pays everyone who hasn't been, and gives back the payday as it then stands:
 * done, or paused with why. Starting it again carries on where it was.
 */
export async function runPayroll(id: string, d: PayrollDeps): Promise<Payroll> {
  const account = d.book.account;
  if (active.has(account)) throw new Error('A payday is already running.');
  active.add(account);
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let p: Payroll;
  let now: { row: string; stage: PayrollStage } | null = null;
  const same = () => {
    if (d.currentAccount()?.toLowerCase() !== account) throw new Pause(ACCOUNT);
  };
  const tell = () => {
    try {
      d.onChange?.(p, now);
    } catch {
      /* only a screen */
    }
  };
  const save = async (next: Payroll) => {
    await d.book.put(next);
    p = next;
    tell();
  };
  const stage = (row: string, s: PayrollStage) => {
    now = { row, stage: s };
    tell();
  };
  const rowOf = (rowId: string) => p.rows.find((r) => r.id === rowId)!;
  const mark = (rowId: string, patch: Partial<PayrollRow>) => save({ ...p, rows: p.rows.map((r) => (r.id === rowId ? { ...r, ...patch } : r)) });
  const entry = async (runId: string) => (await d.runs.list()).find((r) => r.id === runId);
  /** What a payment needs, with the receipt for the gas that was paid. */
  const spendFor = (runId: string): SpendDeps => {
    const s = d.spend(runId);
    return { ...s, relay: withPass(s.relay, p.gas?.pass) };
  };
  const settle = async (runId: string) => {
    const run = await entry(runId);
    if (run && !run.cancelled && !run.settled && !unfinished(run)) await d.runs.change(run.id, run.revision, { kind: 'settled' });
  };

  /** Names whose payment isn't made yet, against the address that was approved. */
  async function checkNames() {
    const made = new Set((await d.runs.list()).filter((r) => !r.cancelled).map((r) => r.id));
    for (const r of p.rows) {
      const to = classifyRecipient(r.to);
      if (to.kind !== 'name' || (r.state !== 'waiting' && r.state !== 'paying') || made.has(r.runId)) continue;
      stage(r.id, 'names');
      const tag = await resolvePayee(to, d.read ?? lookupName).then((x) => x.tag, (e) => {
        throw new Pause(`${r.name}: ${words(e)}`);
      });
      same();
      if (tag !== r.tag) throw new Pause(`@${to.name} points to a different Gloam address than when you approved this. Check with ${r.name}, or tap their name to leave them out.`);
    }
  }

  /** A second person's word, where one is asked for: read again each time, so one that ran out or a new rule counts at once. */
  async function checkApproval() {
    const { policy } = await d.book.read();
    const got = await approvalOf(p, d.owner, policy, { read: d.read, contractCheck: d.contractCheck, now: d.now?.() });
    if (got && !got.ok) throw new Pause(got.message);
  }

  /** The payday's gas, before its first payment (./payrollGas). One that was already paying people goes on as it began. */
  async function payCost() {
    if (!d.gas) return;
    const { net, token } = homeOf(p);
    const made = new Set((await d.runs.list()).filter((r) => !r.cancelled).map((r) => r.id));
    const left = p.order.map(rowOf).filter((r) => (r.state === 'waiting' || r.state === 'paying') && !made.has(r.runId));
    if (p.gas?.status !== 'paid') {
      if (!left.length || (!p.gas && p.rows.some((r) => r.state === 'paid' || r.doneWei || made.has(r.runId)))) return;
      if (d.shouldStop?.()) throw new Pause('');
      await checkApproval();
      stage(left[0].id, 'cost');
    }
    await d.lock(() =>
      payRunGas({
        owner: d.owner,
        net,
        token,
        gas: p.gas,
        save: (gas) => save({ ...p, gas }),
        people: left.length,
        notes: async () => payrollNotes(await d.notes(), net, token),
        short: (notes, cost) => {
          const plan = payOrder(left.map((r) => ({ id: r.id, amountWei: leftToPay(r), link: !r.tag })), notes, token.address, cost);
          return plan.ok ? null : notCovered(plan, left, net, token, cost);
        },
        spend: d.spend(p.id),
        engine: d.engine,
        server: d.gas!,
        same,
        spent: d.spent,
        client: d.client,
        now: d.now,
        sleep,
      }),
    );
  }

  /** Makes this person's payment and writes it in the journal. Nothing is sent. */
  async function prepare(r: PayrollRow) {
    const { net, token } = homeOf(p);
    const notes = payrollNotes(await d.notes(), net, token);
    same();
    const q = { notes, net, token, amountWei: leftToPay(r), payNote: r.note, owner: d.owner, engine: d.engine, client: d.client, spent: d.spent };
    const plan = r.tag ? await (MULTI_SEND ? planPrivateSend : planSend)({ ...q, to: r.tag, runId: r.runId }) : await planLink(q);
    same();
    await savePayrollPayment(plan, { runId: r.runId, payroll: { id: p.id, row: r.id } }, d.runs, d.spend(r.runId));
  }

  /**
   * An entry that can never finish: a balance it was to spend went into
   * something else. What did land stays theirs, and the rest gets a new entry.
   */
  async function letGo(rowId: string, run: PaymentRun) {
    const deps = spendFor(run.id);
    if (!run.stopped) await d.lock(() => endSavedPayment(d.runs, run.id, 'stop', deps.store));
    const got = landedWei(run);
    if (got > 0n) await d.lock(() => resumeSavedPayment(d.runs, run.id, deps, d.currentAccount));
    const r = rowOf(rowId);
    await mark(rowId, { runId: newRunId(), ...(got > 0n ? { doneWei: (BigInt(r.doneWei ?? '0') + got).toString() } : {}) });
    await settle(run.id);
  }

  async function pay(rowId: string) {
    let looks = 0;
    let tries = 0;
    for (;;) {
      same();
      const r = rowOf(rowId);
      if (r.state !== 'paying') await mark(rowId, { state: 'paying' });
      let run = await entry(r.runId);
      if (run?.cancelled) {
        await mark(rowId, { runId: newRunId() });
        continue;
      }
      if (run?.stopped) {
        await letGo(rowId, run);
        continue;
      }
      try {
        if (!run) {
          // The journal keeps a payday's entries until they are written down here, so this is belt and braces.
          const kept = (await d.spend(r.runId).store.list()).filter((n) => n.id.startsWith(sentId(r.runId, 0).slice(0, -1)));
          if (kept.some((n) => n.txHash)) throw new Pause(`${r.name} looks paid already in Activity. Check there before you pay them again.`);
          await checkApproval();
          stage(rowId, 'proof');
          await d.lock(() => prepare(r));
        }
        stage(rowId, looks > 0 ? 'checking' : 'sending');
        await d.lock(() => resumeSavedPayment(d.runs, r.runId, spendFor(r.runId), d.currentAccount));
        await mark(rowId, { state: 'paid', paidAt: Date.now() });
        await settle(r.runId);
        return;
      } catch (e) {
        if (e instanceof Pause || d.currentAccount()?.toLowerCase() !== account) throw e instanceof Pause ? e : new Pause(ACCOUNT);
        run = await entry(r.runId);
        const landed = run?.parts.every((x) => x.state === 'landed');
        if (run?.parts.some((x) => x.state === 'conflict')) {
          if (++tries > 3) throw new Pause(words(e));
          await letGo(rowId, run);
          continue;
        }
        if (run?.parts.some((x) => x.state === 'uncertain') || landed) {
          // Sent, and not settled yet: only ever looked at again, or the very same payment sent again.
          if (++looks > 4) throw new Pause(HELD);
          stage(rowId, 'checking');
          await sleep(2_000 * looks);
          continue;
        }
        // Nothing of it is out. Words meant for the person (not enough, a wrong address) are not worth trying again.
        if (e instanceof SpendRefused || ++tries > 2) throw new Pause(words(e));
        await sleep(2_500 * tries);
      }
    }
  }

  /** Payments that landed and whose message to the person didn't get through: sent again. */
  async function announce() {
    for (const run of (await d.runs.list()).filter((r) => r.payroll?.id === p.id && !r.cancelled && !r.settled)) {
      const row = p.rows.find((r) => r.id === run.payroll!.row);
      // Only entries the payday has already accounted for.
      if (!row || (row.runId === run.id && row.state !== 'paid')) continue;
      try {
        if (unfinished(run)) await d.lock(() => resumeSavedPayment(d.runs, run.id, spendFor(run.id), d.currentAccount));
        await settle(run.id);
      } catch {
        /* Paid either way. Tried again the next time this payday is opened. */
      }
    }
  }

  try {
    same();
    const found = await d.book.get(id);
    if (!found) throw new Error('That payday is not on this phone.');
    p = found;
    if (!finished(p.status)) {
      await save({ ...p, status: 'running', why: undefined });
      try {
        homeOf(p);
        await checkNames();
        await payCost();
        for (const rowId of p.order) {
          const s = rowOf(rowId).state;
          if (s === 'paid' || s === 'left') continue;
          if (d.shouldStop?.()) throw new Pause('');
          await pay(rowId);
        }
        now = null;
        await save({ ...p, status: 'done' });
      } catch (e) {
        now = null;
        const why = words(e);
        await save({ ...p, status: 'paused', why: e instanceof Pause && !e.message ? undefined : why });
      }
    }
    if (d.currentAccount()?.toLowerCase() === account) await announce();
    return p;
  } finally {
    active.delete(account);
  }
}

/** People of this payday whose payment is theirs, but whose Gloam hasn't been told yet. */
export const untold = async (runs: PaymentRunStore, id: string) =>
  new Set((await runs.list()).filter((r) => r.payroll?.id === id && r.parts.some((p) => p.state === 'landed' && p.memoPending)).map((r) => r.payroll!.row));

/**
 * Leaves people out of a payday that isn't running, for good: one, or everyone
 * not paid yet (which ends it). Refused while a payment to one of them may
 * still land. What part of it had landed stays theirs.
 */
export async function leaveOut(id: string, who: string | 'rest', d: Pick<PayrollDeps, 'book' | 'runs' | 'spend' | 'lock' | 'currentAccount'>): Promise<Payroll> {
  if (active.has(d.book.account)) throw new Error('This payday is running. Stop it first.');
  active.add(d.book.account);
  try {
    let p = await d.book.get(id);
    if (!p) throw new Error('That payday is not on this phone.');
    if (finished(p.status)) return p;
    const pick = p.rows.filter((r) => (who === 'rest' || r.id === who) && (r.state === 'waiting' || r.state === 'paying'));
    const runs = await d.runs.list();
    const entries = pick.map((r) => ({ r, run: runs.find((x) => x.id === r.runId && !x.cancelled) }));
    for (const { r, run } of entries) {
      if (run?.parts.some((x) => x.state === 'uncertain')) throw new Error(`The payment to ${r.name} may still go through. Carry on first, so it can be checked.`);
      if (run && run.parts.every((x) => x.state === 'landed')) throw new Error(`${r.name} was already paid. Carry on first, so it is written down.`);
    }
    for (const { r, run } of entries) {
      let done = BigInt(r.doneWei ?? '0');
      if (run) {
        const deps = d.spend(run.id);
        if (!run.stopped) await d.lock(() => endSavedPayment(d.runs, run.id, run.parts.every((x) => !x.attempted && x.state === 'ready') ? 'cancel' : 'stop', deps.store));
        const got = landedWei(run);
        if (got > 0n) await d.lock(() => resumeSavedPayment(d.runs, run.id, deps, d.currentAccount));
        done += got;
      }
      p = { ...p, rows: p.rows.map((x): PayrollRow => (x.id === r.id ? { ...x, state: 'left', runId: newRunId(), ...(done > 0n ? { doneWei: done.toString() } : {}) } : x)) };
      await d.book.put(p);
      const after = run && (await d.runs.list()).find((x) => x.id === run.id);
      if (after && !after.cancelled && !unfinished(after)) await d.runs.change(after.id, after.revision, { kind: 'settled' });
    }
    const rest = p.rows.some((r) => r.state === 'waiting' || r.state === 'paying');
    const paid = p.rows.some((r) => r.state === 'paid');
    p = { ...p, status: rest ? 'paused' : who === 'rest' || !paid ? 'ended' : 'done', why: undefined };
    await d.book.put(p);
    return p;
  } finally {
    active.delete(d.book.account);
  }
}
