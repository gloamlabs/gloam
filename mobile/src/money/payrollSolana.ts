/**
 * A payday from a private account on Solana. The same page, team and book as
 * one from a vault (./payroll), and gloam.trade's own way of paying it
 * (app/src/lib/solanaRings/payroll): one private transfer pays up to fifteen
 * people, and lands whole or not at all. Everyone is paid once, whatever
 * happens on the way:
 *
 *  - a batch is written down before it goes out, with the notes it spends and
 *    its blockhash. Whatever is lost after that, the next thing done is to ask
 *    Solana what became of it, and nothing else goes out until that is known
 *  - it is paid again only when Solana failed it, or when its blockhash ran out
 *    with its notes unspent, so it can never land
 *  - someone without an address gets a claim link. The link is kept in the
 *    account's own list (./chains/moves) before any money moves for it, and each
 *    is paid in a transfer of its own, so each has a row of its own
 *
 * A second person can't approve one of these yet, so with approvers set none
 * is started and none goes on.
 *
 * All storage and network come in from outside: scripts/selftest-payroll-solana.mts.
 */
import { CHAIN_ASSETS, SOLANA_ID } from './chains/assets';
import type { SolanaTeamBuilt, SolanaTeamLooked, SolanaTeamSent } from './chains/types';
import { approversNow, type ApprovalPolicy } from './payrollApproval';
import { finished, type Payroll, type PayrollBook, type PayrollPerson, type PayrollRow } from './payrollBook';
import { newRunId } from './multiSend';
import { isSolanaPayee, PAYROLL_MAX, weiOf } from './payroll';
import { SpendRefused } from './spend';
import { randomBytes } from './vault/seal';

export const BATCH_MAX = 15;
/** Between two sends, so no more than nine go out in a minute: the relay takes ten. */
export const GAP_MS = 7_000;
export const LOOK_EVERY_MS = 4_000;
/** The longest a batch is asked about before the payday stops with it still open. A blockhash lasts about a minute. */
export const LOOK_FOR_MS = 4 * 60_000;
/** After this one that can't be asked about any more is given up on when its payday is ended: it said long ago whatever it will say. */
export const GIVE_UP_MS = 10 * 60_000;
/** Questions about it that go unanswered, one after another, before the payday stops. */
const MISSES = 5;
/** Asked to stop while Solana hasn't said yet: this long after the send it stops anyway. */
const STOP_AFTER_MS = 90_000;
const LIMITED_TRIES = 6;

const hex = (bytes: number) => Array.from(randomBytes(bytes), (b) => b.toString(16).padStart(2, '0')).join('');

/** The dollars a team can be paid from there. */
export const SOLANA_DOLLARS = CHAIN_ASSETS.solana.filter((a) => a.stable);
export const NO_APPROVAL = 'Someone has to approve your paydays, and that doesn’t work from Solana yet. Pay this one from another network.';

/** Someone on the team who can't be paid from Solana as they are written down, in words, or null. */
export function solanaMisfit(people: readonly Pick<PayrollPerson, 'name' | 'to'>[], own?: string): string | null {
  const x = people.find((p) => p.to.trim() && !isSolanaPayee(p.to));
  if (x) return `${x.name} has no Solana address here. Tap their name to add one, or leave it empty to pay them with a link.`;
  const me = own && people.find((p) => p.to.trim() === own);
  return me ? `${me.name} is paid at your own Solana account. Tap their name to change it.` : null;
}
/** The same the other way round: someone paid on Solana, and a payday from a vault. */
export function vaultMisfit(people: readonly Pick<PayrollPerson, 'name' | 'to'>[]): string | null {
  const x = people.find((p) => isSolanaPayee(p.to));
  return x ? `${x.name} is paid on Solana. Pay from Solana, or tap their name to change where they are paid.` : null;
}

/** Where each person is paid, by their id. Throws with their name when one has no private account there. */
export async function checkSolanaPeople(people: PayrollPerson[], own: string, canPay: (owners: string[]) => Promise<Record<string, boolean>>): Promise<Map<string, string>> {
  const wrong = solanaMisfit(people, own);
  if (wrong) throw new SpendRefused(wrong);
  const out = new Map(people.filter((p) => p.to.trim()).map((p) => [p.id, p.to.trim()]));
  if (!out.size) return out;
  const ready = await canPay([...new Set(out.values())]);
  const not = people.find((p) => out.has(p.id) && ready[out.get(p.id)!] !== true);
  if (not) throw new SpendRefused(`${not.name} has no private account at that Solana address. Ask for the one on their Receive page, or leave it empty to pay them with a link.`);
  return out;
}

/** A payday as it was agreed to. Nothing is made or sent. */
export function draftSolanaPayroll(p: { people: PayrollPerson[]; tags: Map<string, string>; account: { id: string; address: string }; symbol: string; balance: bigint; now?: number; covers?: string }): Payroll {
  const asset = SOLANA_DOLLARS.find((a) => a.symbol === p.symbol);
  if (!asset) throw new SpendRefused('A team is paid from dollars.');
  if (!p.people.length) throw new SpendRefused('Add someone to pay first.');
  if (p.people.length > PAYROLL_MAX) throw new SpendRefused(`A payday takes up to ${PAYROLL_MAX} people.`);
  const wrong = solanaMisfit(p.people, p.account.address);
  if (wrong) throw new SpendRefused(wrong);
  const rows = p.people.map((x): PayrollRow => {
    const wei = weiOf(x.amount, asset.decimals);
    if (!x.name.trim() || wei === null) throw new SpendRefused(`${x.name || 'One person'}: enter an amount above zero.`);
    const to = x.to.trim();
    if (to && p.tags.get(x.id) !== to) throw new SpendRefused(`${x.name}: their address was not checked. Try again.`);
    return { id: hex(8), person: x.id, name: x.name.trim(), to, ...(to ? { tag: to } : {}), amountWei: wei.toString(), state: 'waiting', runId: newRunId() };
  });
  const need = rows.reduce((s, r) => s + BigInt(r.amountWei), 0n);
  if (need > p.balance) throw new SpendRefused(`You are ${Number(need - p.balance) / 10 ** asset.decimals} ${asset.symbol} short on Solana.`);
  return {
    v: 1, id: hex(16), createdAt: p.now ?? Date.now(), chainId: SOLANA_ID, pool: '', asset: asset.id, symbol: asset.symbol, decimals: asset.decimals,
    account: { chain: 'solana', id: p.account.id, address: p.account.address }, rows, order: rows.map((r) => r.id), status: 'paused', ...(p.covers ? { covers: p.covers } : {}),
  };
}

export type SolanaNow = { row: string; rows: readonly string[]; stage: 'proof' | 'sending' | 'checking' };
export type SolanaPayrollDeps = {
  book: Pick<PayrollBook, 'account' | 'get' | 'put'> & { read: () => Promise<{ policy: ApprovalPolicy | null }> };
  currentAccount: () => string | null;
  build: (asset: string, people: { to: string; amount: bigint; link?: string }[]) => Promise<SolanaTeamBuilt>;
  send: (batch: string) => Promise<SolanaTeamSent>;
  /** Forgets one that was never sent. */
  drop: (batch: string) => Promise<unknown>;
  /** What became of one that is out. Throws, in words, when that can't be told just now. */
  look: (b: NonNullable<Payroll['batch']>) => Promise<SolanaTeamLooked>;
  /** Makes a claim link and keeps it. Nothing is sent. Resolves to its one-time account. */
  makeLink: (asset: string, amount: bigint) => Promise<string>;
  /** The kept link of that one-time account. */
  linkAt: (to: string) => Promise<string | null>;
  /** Forgets a link no money ever went into. */
  unmakeLink: (to: string) => Promise<unknown>;
  /** Writes in Activity what landed, and that a link is paid. Asked for twice, it says the same thing. */
  landed: (p: Payroll, rows: PayrollRow[], signature: string) => Promise<unknown>;
  shouldStop?: () => boolean;
  /** `now`: the first of who is being paid, and all of them. */
  onChange?: (p: Payroll, now: SolanaNow | null) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

/** Stops here, with words for the person. No words: they asked for it. */
class Pause extends Error {}
const ACCOUNT = 'The active account changed, so this payday was paused.';
const HELD = 'Solana hasn’t said yet whether the last payment went through. It can only land once. Carry on in a minute to check it.';
const DROPPED = 'Solana didn’t take the last payment, twice, so nobody in it was paid. Carry on to send it again.';
const FAILED = 'The last payment failed on Solana, so nobody in it was paid. Carry on to try again.';
const BUSY = 'Gloam’s relay is at its limit for now. Carry on in a few minutes.';
const words = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong.');

const active = new Set<string>();
export const solanaPayrollRunning = (account: string) => active.has(account.toLowerCase());

/** How long to wait after the relay said it had enough: to its next minute, then half a minute more each time. */
export const limitedFor = (tries: number, now: number) => 60_000 - (now % 60_000) + 1_500 + Math.max(0, tries - 1) * 30_000;

const owed = (r: PayrollRow) => r.state === 'waiting' || r.state === 'paying';
const withRows = (p: Payroll, ids: readonly string[], patch: Partial<PayrollRow>): PayrollRow[] => p.rows.map((r) => (ids.includes(r.id) ? { ...r, ...patch } : r));
const rowsOf = (p: Payroll, ids: readonly string[]) => p.rows.filter((r) => ids.includes(r.id));

/** The batch that is out, landed. Activity first: closed in between, it is still open here, and settling it again says the same thing. */
async function landedIn(p: Payroll, signature: string, d: Pick<SolanaPayrollDeps, 'landed' | 'now'>): Promise<Payroll> {
  const ids = p.batch!.rows;
  await d.landed(p, rowsOf(p, ids), signature);
  return { ...p, batch: undefined, rows: withRows(p, ids, { state: 'paid', paidAt: (d.now ?? Date.now)() }) };
}

/** Asks once what became of the batch that is out. Null: it may still land. The payday that comes back is not saved yet. */
async function askAbout(p: Payroll, d: Pick<SolanaPayrollDeps, 'look' | 'landed' | 'now'>): Promise<{ p: Payroll; state: 'landed' | 'failed' | 'dropped' } | null> {
  const got = await d.look(p.batch!);
  if (got.state === 'pending') return null;
  if (got.state === 'landed') return { p: await landedIn(p, got.signature, d), state: 'landed' };
  return { p: { ...p, batch: undefined, rows: withRows(p, p.batch!.rows, { state: 'waiting' }) }, state: got.state };
}

/**
 * Pays everyone who hasn't been, and gives back the payday as it then stands:
 * done, or paused with why. Starting it again carries on where it was.
 */
export async function runSolanaPayroll(id: string, d: SolanaPayrollDeps): Promise<Payroll> {
  const account = d.book.account;
  if (active.has(account)) throw new Error('A payday is already running.');
  active.add(account);
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const clock = d.now ?? Date.now;
  let p: Payroll;
  let at: SolanaNow | null = null;
  const same = () => {
    if (d.currentAccount()?.toLowerCase() !== account) throw new Pause(ACCOUNT);
  };
  const tell = () => {
    try {
      d.onChange?.(p, at);
    } catch {
      /* only a screen */
    }
  };
  const save = async (next: Payroll) => {
    await d.book.put(next);
    p = next;
    tell();
  };
  const stage = (rows: readonly string[], s: SolanaNow['stage']) => {
    at = { row: rows[0], rows, stage: s };
    tell();
  };
  const stopped = () => {
    if (d.shouldStop?.()) throw new Pause('');
  };
  /** A wait someone can end. */
  const rest = async (ms: number) => {
    for (let left = ms; left > 0; left -= 1_000) {
      stopped();
      await sleep(Math.min(left, 1_000));
    }
  };

  let drops = 0;
  /** Asks Solana about the batch that is out until it is settled, and writes that down. */
  async function settle() {
    const since = clock();
    let misses = 0;
    for (;;) {
      same();
      stage(p.batch!.rows, 'checking');
      let got: Awaited<ReturnType<typeof askAbout>>;
      try {
        got = await askAbout(p, d);
        misses = 0;
      } catch (e) {
        // Not an answer. It stays open, and nothing else goes out.
        if (++misses >= MISSES) throw new Pause(words(e));
        got = null;
      }
      if (!got) {
        if (clock() - since >= STOP_AFTER_MS) stopped();
        if (clock() - since >= LOOK_FOR_MS) throw new Pause(HELD);
        await sleep(LOOK_EVERY_MS);
        continue;
      }
      await save(got.p);
      if (got.state === 'landed') drops = 0;
      else if (got.state === 'failed') throw new Pause(FAILED);
      else if (++drops >= 2) throw new Pause(DROPPED);
      return;
    }
  }

  async function pay() {
    let size = BATCH_MAX;
    let limited = 0;
    for (;;) {
      same();
      if (p.batch) {
        await settle();
        continue;
      }
      stopped();
      const next = p.order.map((x) => p.rows.find((r) => r.id === x)!).filter(owed);
      if (!next.length) return;
      const wait = p.sentAt === undefined ? 0 : Math.min(GAP_MS, p.sentAt + GAP_MS - clock());
      if (wait > 0) {
        await rest(wait);
        continue;
      }
      // The first one's kind decides: people by address together, a link by itself.
      let group = next[0].tag ? next.filter((r) => r.tag).slice(0, size) : [next[0]];
      stage(group.map((r) => r.id), 'proof');
      let link: string | null = null;
      if (!group[0].tag) {
        link = group[0].linkTo ? await d.linkAt(group[0].linkTo) : null;
        if (!link) {
          const linkTo = await d.makeLink(p.asset, BigInt(group[0].amountWei));
          await save({ ...p, rows: withRows(p, [group[0].id], { linkTo }) });
          group = rowsOf(p, [group[0].id]);
          link = await d.linkAt(linkTo);
          if (!link) throw new Pause(`The link for ${group[0].name} couldn’t be saved on this phone, so nothing was sent.`);
        }
      }
      // The rule as it is now: someone may have been asked for since.
      if (approversNow((await d.book.read()).policy, clock()).length) throw new Pause(NO_APPROVAL);
      const built = await d.build(p.asset, group.map((r) => ({ to: r.tag ?? r.linkTo!, amount: BigInt(r.amountWei), ...(link ? { link } : {}) })));
      if (built.state === 'too_big') {
        if (group.length === 1) throw new Pause(`Your ${p.symbol} is in too many small pieces to pay ${group[0].name} in one go. Send yourself a larger amount first, or lower theirs.`);
        size = Math.max(1, Math.floor(group.length / 2));
        continue;
      }
      const ids = group.map((r) => r.id);
      try {
        same();
        await save({ ...p, batch: { rows: ids, nullifiers: built.nullifiers, blockhash: built.blockhash, message: built.message, at: clock() }, rows: withRows(p, ids, { state: 'paying' }) });
      } catch (e) {
        await d.drop(built.batch).catch(() => undefined);
        throw e instanceof Pause ? e : new Pause('This phone couldn’t save the payday, so the next payment wasn’t sent. Free some space and carry on.');
      }
      stage(ids, 'sending');
      const sent = await d.send(built.batch).catch(() => null);
      // No answer: it may be out. The next turn asks Solana.
      if (!sent) continue;
      if (sent.state === 'refused') {
        await save({ ...p, batch: undefined, sentAt: clock(), rows: withRows(p, ids, { state: 'waiting' }) });
        if (sent.status !== 429) throw new Pause(sent.message);
        if (++limited > LIMITED_TRIES) throw new Pause(BUSY);
        await rest(limitedFor(limited, clock()));
        continue;
      }
      limited = 0;
      await save({ ...p, sentAt: clock(), batch: { ...p.batch!, signature: sent.signature } });
      if (sent.state !== 'landed') continue;
      await save(await landedIn(p, sent.signature, d));
      drops = 0;
    }
  }

  try {
    same();
    const found = await d.book.get(id);
    if (!found) throw new Error('That payday is not on this phone.');
    p = found;
    if (!p.account) throw new Error('That payday is not from Solana.');
    if (finished(p.status)) return p;
    await save({ ...p, status: 'running', why: undefined });
    try {
      await pay();
      at = null;
      // Nobody known to be paid is not a payday that is done.
      await save({ ...p, status: p.rows.some((r) => r.state === 'paid') ? 'done' : 'ended' });
    } catch (e) {
      at = null;
      const why = words(e);
      await save({ ...p, status: 'paused', why: e instanceof Pause && !e.message ? undefined : why });
    }
    return p;
  } finally {
    active.delete(account);
  }
}

/**
 * Leaves people out of a payday that isn't running, for good. One that is out is
 * asked about first, and refused while it may still land. One from long ago that
 * nobody can say anything about any more (its account has left this phone, say)
 * never keeps a payday from being ended: those people may have been paid.
 */
export async function leaveOutSolana(id: string, who: string | 'rest', d: Pick<SolanaPayrollDeps, 'book' | 'unmakeLink' | 'look' | 'landed' | 'now'>): Promise<Payroll> {
  if (active.has(d.book.account)) throw new Error('This payday is running. Stop it first.');
  active.add(d.book.account);
  try {
    let p = await d.book.get(id);
    if (!p) throw new Error('That payday is not on this phone.');
    if (finished(p.status)) return p;
    const now = d.now ?? Date.now;
    let gaveUp = false;
    const inBatch = p.batch && p.rows.find((r) => p!.batch!.rows.includes(r.id) && (who === 'rest' || r.id === who));
    if (p.batch && inBatch) {
      const old = now() - p.batch.at >= GIVE_UP_MS;
      let got: Awaited<ReturnType<typeof askAbout>> = null;
      let unread: unknown = null;
      try {
        got = await askAbout(p, d);
      } catch (e) {
        unread = e;
      }
      if (got) p = got.p;
      else if (who === 'rest' && old) {
        gaveUp = true;
        p = { ...p, batch: undefined, rows: withRows(p, p.batch.rows, { state: 'left', unsure: true }) };
      } else throw unread instanceof Error && old ? unread : new Error(`The payment to ${inBatch.name} may still go through. Try again in a minute.`);
      await d.book.put(p);
    }
    const pick = p.rows.filter((r) => (who === 'rest' || r.id === who) && owed(r));
    const rows = p.rows.map((r): PayrollRow => (pick.includes(r) ? { ...r, state: 'left' } : r));
    const rest = rows.some(owed);
    // Asked to end one whose last payment turned out to have landed: that is a payday that is done.
    const cut = who === 'rest' && (gaveUp || pick.length > 0);
    const next: Payroll = { ...p, rows, status: rest ? 'paused' : cut || !rows.some((r) => r.state === 'paid') ? 'ended' : 'done', why: undefined };
    await d.book.put(next);
    for (const r of pick) if (r.linkTo) await Promise.resolve(d.unmakeLink(r.linkTo)).catch(() => undefined);
    return next;
  } finally {
    active.delete(d.book.account);
  }
}
