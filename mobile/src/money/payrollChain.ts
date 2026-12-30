/**
 * A payday from a private account on its own chain (./payrollSolana, ./payrollStarknet):
 * the same page, team and book as one from a vault (./payroll), and gloam.trade's own way
 * of paying it there, where one private transaction pays several people and lands whole or
 * not at all. Everyone is paid once, whatever happens on the way:
 *
 *  - a transaction is written down before it goes out, with what tells it from any other.
 *    Whatever is lost after that, the next thing done is to ask the chain what became of
 *    it, and nothing else goes out until that is known
 *  - it is paid again only when it failed there, or when it can never land any more
 *  - where nobody can tell, it is never sent again: the people in it are left out, and
 *    said to be unsure
 *  - someone without an address gets a claim link. The link is kept in the account's own
 *    list (./chains/moves) before any money moves for it
 *
 * A second person can't approve one of these yet, so with approvers set none is started
 * and none goes on.
 *
 * All storage and network come in from outside: scripts/selftest-payroll-solana.mts and
 * scripts/selftest-payroll-starknet.mts.
 */
import { CHAIN_ASSETS } from './chains/assets';
import type { ChainMoveRecord } from './chains/moves';
import { newRunId } from './multiSend';
import { PAYROLL_MAX, payeeKey, placeId, placeName, placeOf, weiOf, type Place } from './payroll';
import { approversNow, type ApprovalPolicy } from './payrollApproval';
import { finished, type Payroll, type PayrollBatch, type PayrollBook, type PayrollPerson, type PayrollRow } from './payrollBook';
import { SpendRefused } from './spend';
import { randomBytes } from './vault/seal';

/** What is different from one chain to another. */
export type Rail = {
  chain: Place;
  /** The most people one transaction is tried with. */
  batchMax: number;
  /** The most claim links one pays. One: each is paid by itself. */
  linksMax: number;
  /** Between two sends. */
  gapMs: number;
  lookEveryMs: number;
  /** The longest one is asked about before the payday stops with it still open. */
  lookForMs: number;
  /** After this one that can't be asked about any more is given up on when its payday is ended: it said long ago whatever it will say. */
  giveUpMs: number;
  /** What was made stays good for a while, so it goes again as it is when the relay is at its limit. */
  sameAgain?: boolean;
  noApproval: string;
};
/** Questions about it that go unanswered, one after another, before the payday stops. */
const MISSES = 5;
/** Asked to stop while the chain hasn't said yet: this long after the send it stops anyway. */
const STOP_AFTER_MS = 90_000;
const LIMITED_TRIES = 6;

export type ChainNow = { row: string; rows: readonly string[]; stage: 'link' | 'proof' | 'sending' | 'checking' };
/** What the chain's own part of a batch is: everything but who is in it and when. */
type Out = PayrollBatch extends infer B ? (B extends PayrollBatch ? Omit<B, 'rows' | 'at' | 'signature'> : never) : never;
export type ChainBuilt =
  | { state: 'built'; batch: string; out: Out; /** How many of them, from the first, are in it. */ count: number }
  | { state: 'too_big' }
  /** It can't be made as things are, in words. `fee`: Gloam's fee as it is now, agreed to by carrying on. */
  | { state: 'stop'; why: string; fee?: string };
export type ChainSent = { state: 'landed' | 'failed' | 'dropped' | 'pending'; signature: string } | { state: 'refused'; status: number; message: string };
/** `unknown`: nobody can tell, now or later. */
export type ChainLooked = { state: 'landed'; signature: string } | { state: 'failed' | 'dropped' | 'pending' | 'unknown' };
export type ChainPayrollDeps = {
  book: Pick<PayrollBook, 'account' | 'get' | 'put'> & { read: () => Promise<{ policy: ApprovalPolicy | null }> };
  currentAccount: () => string | null;
  rail: Rail;
  /** Makes the next one and sends nothing. `fee`: Gloam's fee for one, as it was agreed to. */
  build: (asset: string, people: { to: string; amount: bigint; link?: string; /** What openLink said. */ openedAt?: number }[], fee?: string) => Promise<ChainBuilt>;
  send: (batch: string) => Promise<ChainSent>;
  /** Forgets one that was never sent. */
  drop: (batch: string) => Promise<unknown>;
  /** What became of one that is out. Throws, in words, when that can't be told just now. */
  look: (b: PayrollBatch, asset: string) => Promise<ChainLooked>;
  /** Makes a claim link and keeps it. Nothing is sent. Resolves to its one-time account. */
  makeLink: (asset: string, amount: bigint) => Promise<string>;
  /** Opens that one-time account, where one has to be open before it is paid, and says since which block it is. Safe to ask twice. */
  openLink?: (link: string) => Promise<number>;
  /** The kept link of that one-time account. */
  linkAt: (to: string) => Promise<string | null>;
  /** Forgets a link no money ever went into. */
  unmakeLink: (to: string) => Promise<unknown>;
  /** Writes in Activity what landed, and that a link is paid. Asked for twice, it says the same thing. */
  landed: (p: Payroll, rows: PayrollRow[], signature: string) => Promise<unknown>;
  shouldStop?: () => boolean;
  /** `now`: the first of who is being paid, and all of them. */
  onChange?: (p: Payroll, now: ChainNow | null) => void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
};

/** Stops here, with words for the person. No words: they asked for it. */
class Pause extends Error {}
const ACCOUNT = 'The active account changed, so this payday was paused.';
const held = (r: Rail) => `${placeName(r.chain)} hasn’t said yet whether the last payment went through. It can only land once. Carry on in a minute to check it.`;
const dropped = (r: Rail) => `${placeName(r.chain)} didn’t take the last payment, twice, so nobody in it was paid. Carry on to send it again.`;
const failed = (r: Rail) => `The last payment failed on ${placeName(r.chain)}, so nobody in it was paid. Carry on to try again.`;
const unsure = (rows: readonly PayrollRow[]) => `Nobody can tell whether the last payment went through, so it won’t be sent again. Ask ${rows.length === 1 ? rows[0].name : `the ${rows.length} people in it`} before you pay them again.`;
const BUSY = 'Gloam’s relay is at its limit for now. Carry on in a few minutes.';
const words = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong.');

const hex = (bytes: number) => Array.from(randomBytes(bytes), (b) => b.toString(16).padStart(2, '0')).join('');

/** The dollars a team can be paid from there. */
export const dollarsAt = (place: Place) => CHAIN_ASSETS[place].filter((a) => a.stable);

/** Someone on the team who can't be paid from there (null: from a vault) as they are written down, in words, or null. `own`: the account that pays. */
export function misfit(people: readonly Pick<PayrollPerson, 'name' | 'to'>[], place: Place | null, own?: string): string | null {
  if (!place) {
    const x = people.find((p) => placeOf(p.to));
    const there = x && placeName(placeOf(x.to)!);
    return x ? `${x.name} is paid on ${there}. Pay from ${there}, or tap their name to change where they are paid.` : null;
  }
  const x = people.find((p) => p.to.trim() && placeOf(p.to) !== place);
  if (x) return `${x.name} has no ${placeName(place)} address here. Tap their name to add one, or leave it empty to pay them with a link.`;
  const me = own && people.find((p) => p.to.trim() && payeeKey(p.to) === payeeKey(own));
  return me ? `${me.name} is paid at your own ${placeName(place)} account. Tap their name to change it.` : null;
}

/** A payday as it was agreed to. Nothing is made or sent. `fee`: Gloam's for one transaction, and about what they come to in all. */
export function draftChainPayroll(p: { place: Place; people: PayrollPerson[]; tags: Map<string, string>; account: { id: string; address: string }; symbol: string; balance: bigint; fee?: { one: bigint; all: bigint }; now?: number; covers?: string }): Payroll {
  const asset = dollarsAt(p.place).find((a) => a.symbol === p.symbol);
  if (!asset) throw new SpendRefused('A team is paid from dollars.');
  if (!p.people.length) throw new SpendRefused('Add someone to pay first.');
  if (p.people.length > PAYROLL_MAX) throw new SpendRefused(`A payday takes up to ${PAYROLL_MAX} people.`);
  const wrong = misfit(p.people, p.place, p.account.address);
  if (wrong) throw new SpendRefused(wrong);
  const rows = p.people.map((x): PayrollRow => {
    const wei = weiOf(x.amount, asset.decimals);
    if (!x.name.trim() || wei === null) throw new SpendRefused(`${x.name || 'One person'}: enter an amount above zero.`);
    const to = x.to.trim();
    if (to && p.tags.get(x.id) !== to) throw new SpendRefused(`${x.name}: their address was not checked. Try again.`);
    return { id: hex(8), person: x.id, name: x.name.trim(), to, ...(to ? { tag: to } : {}), amountWei: wei.toString(), state: 'waiting', runId: newRunId() };
  });
  const need = rows.reduce((s, r) => s + BigInt(r.amountWei), 0n) + (p.fee?.all ?? 0n);
  if (need > p.balance) throw new SpendRefused(`You are ${Number(need - p.balance) / 10 ** asset.decimals} ${asset.symbol} short on ${placeName(p.place)}${p.fee ? ', with Gloam’s fee' : ''}.`);
  return {
    v: 1, id: hex(16), createdAt: p.now ?? Date.now(), chainId: placeId(p.place), pool: '', asset: asset.id, symbol: asset.symbol, decimals: asset.decimals,
    account: { chain: p.place, id: p.account.id, address: p.account.address }, rows, order: rows.map((r) => r.id), status: 'paused', ...(p.fee ? { fee: p.fee.one.toString() } : {}), ...(p.covers ? { covers: p.covers } : {}),
  };
}

/** A new link as it is kept, before any money moves for it (./chains/moves). */
export const linkKept = (place: Place, asset: string, amount: bigint, made: { url: string; address: string }, at: number): ChainMoveRecord => ({
  v: 1, chain: place, tx: made.address, kind: 'link', asset, amount: amount.toString(), got: amount.toString(), fee: '0', to: made.address, at, explorer: null, usd: null, link: made.url,
});

/** What landed as Activity keeps it: each link under its payment, and one row for everyone who was paid at an address. */
export function landedMoves(p: Payroll, rows: readonly PayrollRow[], tx: string, at: number) {
  const place = p.account!.chain;
  const explorer = place === 'solana' ? `https://solscan.io/tx/${tx}` : `https://voyager.online/tx/${tx}`;
  const links = rows.filter((r) => r.linkTo && !r.tag);
  const people = rows.filter((r) => r.tag);
  const b = p.batch?.spends ? p.batch : null;
  const fee = BigInt(b?.fee ?? '0');
  // On Starknet each link cost two of Gloam's fees (its account, and the claim to come), and the payment one more.
  const one = links.length ? fee / BigInt(1 + 2 * links.length) : 0n;
  const units = people.reduce((s, r) => s + BigInt(r.amountWei), 0n).toString();
  const out: ChainMoveRecord | null = people.length
    ? { v: 1, chain: place, tx, kind: 'out', asset: p.asset, amount: units, got: units, fee: fee.toString(), to: people[0].tag!, at, explorer, usd: null, ...(people.length > 1 ? { people: people.length } : {}), ...(b?.first ? { first: true } : {}) }
    : null;
  return { links: links.map((r, i) => ({ to: r.linkTo!, paid: { tx, fee: (one * (i ? 2n : 3n)).toString(), explorer, at, ...(links.length > 1 ? { shared: true as const } : {}) } })), out };
}

const active = new Set<string>();
export const chainPayrollRunning = (account: string) => active.has(account.toLowerCase());

/** How long to wait after the relay said it had enough: to its next minute, then half a minute more each time. */
export const limitedFor = (tries: number, now: number) => 60_000 - (now % 60_000) + 1_500 + Math.max(0, tries - 1) * 30_000;

const owed = (r: PayrollRow) => r.state === 'waiting' || r.state === 'paying';
const withRows = (p: Payroll, ids: readonly string[], patch: Partial<PayrollRow>): PayrollRow[] => p.rows.map((r) => (ids.includes(r.id) ? { ...r, ...patch } : r));
const rowsOf = (p: Payroll, ids: readonly string[]) => p.rows.filter((r) => ids.includes(r.id));

/** The batch that is out, landed. Activity first: closed in between, it is still open here, and settling it again says the same thing. */
async function landedIn(p: Payroll, signature: string, d: Pick<ChainPayrollDeps, 'landed' | 'now'>): Promise<Payroll> {
  const ids = p.batch!.rows;
  await d.landed(p, rowsOf(p, ids), signature);
  const fee = p.batch!.spends ? BigInt(p.batch!.fee) : 0n;
  return { ...p, batch: undefined, ...(fee > 0n ? { fees: (BigInt(p.fees ?? '0') + fee).toString() } : {}), rows: withRows(p, ids, { state: 'paid', paidAt: (d.now ?? Date.now)() }) };
}

/** Asks once what became of the batch that is out. Null: it may still land. The payday that comes back is not saved yet. */
async function askAbout(p: Payroll, d: Pick<ChainPayrollDeps, 'look' | 'landed' | 'now'>): Promise<{ p: Payroll; state: 'landed' | 'failed' | 'dropped' | 'unknown' } | null> {
  const got = await d.look(p.batch!, p.asset);
  if (got.state === 'pending') return null;
  if (got.state === 'landed') return { p: await landedIn(p, got.signature, d), state: 'landed' };
  // They may have been paid: never again from here.
  if (got.state === 'unknown') return { p: { ...p, batch: undefined, rows: withRows(p, p.batch!.rows, { state: 'left', unsure: true }) }, state: 'unknown' };
  return { p: { ...p, batch: undefined, rows: withRows(p, p.batch!.rows, { state: 'waiting' }) }, state: got.state };
}

/**
 * Pays everyone who hasn't been, and gives back the payday as it then stands:
 * done, or paused with why. Starting it again carries on where it was.
 */
export async function runChainPayroll(id: string, d: ChainPayrollDeps): Promise<Payroll> {
  const { rail } = d;
  const account = d.book.account;
  if (active.has(account)) throw new Error('A payday is already running.');
  active.add(account);
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const clock = d.now ?? Date.now;
  let p: Payroll;
  let at: ChainNow | null = null;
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
  const stage = (rows: readonly string[], s: ChainNow['stage']) => {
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
  /** Asks the chain about the batch that is out until it is settled, and writes that down. */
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
        if (clock() - since >= rail.lookForMs) throw new Pause(held(rail));
        await sleep(rail.lookEveryMs);
        continue;
      }
      const who = rowsOf(p, p.batch!.rows);
      await save(got.p);
      if (got.state === 'landed') drops = 0;
      else if (got.state === 'failed') throw new Pause(failed(rail));
      // With nobody left to pay it is over, and each of them says so.
      else if (got.state === 'unknown') {
        if (p.rows.some(owed)) throw new Pause(unsure(who));
      } else if (++drops >= 2) throw new Pause(dropped(rail));
      return;
    }
  }

  async function pay() {
    let size = rail.batchMax;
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
      const wait = p.sentAt === undefined ? 0 : Math.min(rail.gapMs, p.sentAt + rail.gapMs - clock());
      if (wait > 0) {
        await rest(wait);
        continue;
      }
      // The first one's kind decides: people by address together, links on their own.
      let group = next[0].tag ? next.filter((r) => r.tag).slice(0, size) : next.filter((r) => !r.tag).slice(0, Math.min(size, rail.linksMax));
      stage(group.map((r) => r.id), 'proof');
      const links = new Map<string, string>();
      for (const row of group.filter((r) => !r.tag)) {
        let { linkTo } = row;
        let link = linkTo ? await d.linkAt(linkTo) : null;
        if (!link) {
          stopped();
          linkTo = await d.makeLink(p.asset, BigInt(row.amountWei));
          await save({ ...p, rows: withRows(p, [row.id], { linkTo, linkOpen: undefined }) });
          link = await d.linkAt(linkTo);
          if (!link) throw new Pause(`The link for ${row.name} couldn’t be saved on this phone, so nothing was sent.`);
        }
        if (d.openLink && p.rows.find((r) => r.id === row.id)!.linkOpen === undefined) {
          stopped();
          stage([row.id], 'link');
          let block: number;
          try {
            block = await d.openLink(link);
          } catch (e) {
            // So many are opened a day. The ones that are open are paid first; then this one says why it isn't.
            if (links.size) break;
            throw e;
          }
          await save({ ...p, rows: withRows(p, [row.id], { linkOpen: block }) });
        }
        links.set(row.id, link);
      }
      if (links.size) {
        stopped();
        same();
        const ids = [...links.keys()];
        group = ids.map((x) => p.rows.find((r) => r.id === x)!);
        stage(ids, 'proof');
      }
      // The rule as it is now: someone may have been asked for since.
      if (approversNow((await d.book.read()).policy, clock()).length) throw new Pause(rail.noApproval);
      const built = await d.build(p.asset, group.map((r) => ({ to: r.tag ?? r.linkTo!, amount: BigInt(r.amountWei), ...(links.has(r.id) ? { link: links.get(r.id)! } : {}), ...(r.linkOpen !== undefined ? { openedAt: r.linkOpen } : {}) })), p.fee);
      if (built.state === 'stop') {
        // What it costs now, so carrying on is a yes to it.
        if (built.fee) await save({ ...p, fee: built.fee });
        throw new Pause(built.why);
      }
      if (built.state === 'too_big') {
        if (group.length === 1) throw new Pause(`Your ${p.symbol} is in too many small pieces to pay ${group[0].name} in one go. Send yourself a larger amount first, or lower theirs.`);
        size = Math.max(1, Math.floor(group.length / 2));
        continue;
      }
      const ids = group.slice(0, built.count).map((r) => r.id);
      try {
        if (!ids.length) throw new Pause('This payment couldn’t be checked before sending, so it wasn’t sent.');
        same();
        await save({ ...p, batch: { ...built.out, rows: ids, at: clock() }, rows: withRows(p, ids, { state: 'paying' }) });
      } catch (e) {
        await d.drop(built.batch).catch(() => undefined);
        throw e instanceof Pause ? e : new Pause('This phone couldn’t save the payday, so the next payment wasn’t sent. Free some space and carry on.');
      }
      stage(ids, 'sending');
      let sent = await d.send(built.batch).catch(() => null);
      // Nothing went out: the same one again once the minute turns, rather than making another.
      while (rail.sameAgain && sent?.state === 'refused' && sent.status === 429 && limited < LIMITED_TRIES) {
        try {
          await rest(limitedFor(++limited, clock()));
        } catch {
          break;
        }
        sent = await d.send(built.batch).catch(() => null);
      }
      // No answer: it may be out. The next turn asks the chain.
      if (!sent) continue;
      if (sent.state === 'refused') {
        await save({ ...p, batch: undefined, sentAt: clock(), rows: withRows(p, ids, { state: 'waiting' }) });
        await d.drop(built.batch).catch(() => undefined);
        if (sent.status !== 429) throw new Pause(sent.message);
        stopped();
        if (rail.sameAgain || ++limited > LIMITED_TRIES) throw new Pause(BUSY);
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
    if (p.account?.chain !== rail.chain) throw new Error(`That payday is not from ${placeName(rail.chain)}.`);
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
export async function leaveOutChain(id: string, who: string | 'rest', d: Pick<ChainPayrollDeps, 'rail' | 'book' | 'unmakeLink' | 'look' | 'landed' | 'now'>): Promise<Payroll> {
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
      const old = now() - p.batch.at >= d.rail.giveUpMs;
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
