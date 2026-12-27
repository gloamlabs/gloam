/**
 * Taking money that left the Gloam wallet the rest of the way to a private
 * balance on Starknet (./bringIn): one step at a time from its record, each
 * step written down before the next, so it carries on from wherever the app
 * was closed. Pure, with every read and move handed in. Checked by
 * scripts/selftest-bring-in.mts.
 *
 * Nothing after the burn can lose the money or send it twice: Circle's message
 * is used once, whoever hands it over, and can only pay the person's own
 * account. So a step that fails is tried again. The add alone is not: if its
 * answer is lost, the account's balance says how it went.
 */
import { isOrder, type BringIn } from './bringIn';

/** How a look at the bridge's order stands. */
export type OrderStage = 'waiting' | 'moving' | 'done' | 'failed' | 'refunded';
/** Circle's message once it is signed. */
export type Signed = { message: string; attestation: string; nonce: string };
/** Handing it to Starknet: arrived (and the pool may take `amount`), there already, too old a signature, or a fee past what was agreed. */
export type Received = { state: 'landed'; amount: bigint } | { state: 'already'; minted: bigint } | { state: 'expired' } | { state: 'fee'; fee: bigint };

export type FollowDeps = {
  /** The transaction that paid, on its own network: null while it isn't in a block. */
  receipt: (r: BringIn, hash: string) => Promise<'success' | 'reverted' | null>;
  /** The burn a wallet's lost answer was about, looked for in the network's logs. Never one of `known`. */
  findBurn: (r: BringIn, known: readonly string[]) => Promise<string | null>;
  /** Whether the wallet has since sent the transaction with this number. */
  numberUsed: (r: BringIn) => Promise<boolean>;
  order: (id: string) => Promise<{ stage: OrderStage; tx: string | null } | null>;
  /** Null while Circle hasn't signed it; `none` when that transaction sent nothing to Starknet. */
  signed: (r: BringIn) => Promise<Signed | 'none' | null>;
  signAgain: (nonce: string) => Promise<boolean>;
  receive: (r: BringIn, s: Signed) => Promise<Received>;
  /** What sits on the account, not private yet. */
  onAccount: (r: BringIn) => Promise<bigint>;
  add: (r: BringIn, amount: bigint, approved: boolean) => Promise<{ fee: bigint }>;
  keep: (r: BringIn) => Promise<void>;
  now: () => number;
};

/** How it ended. `public`: it is on the Starknet account and still has to be made private. */
export type BringEnd =
  | { state: 'private'; got: bigint }
  | { state: 'public'; why: string }
  | { state: 'unsure'; why: string }
  | { state: 'back'; why: string }
  | { state: 'never'; why: string };

/** One step: the record as it stands now, how it ended, or nothing new yet (`wait` ms, with what to say if it is stuck). */
export type Step = { go: BringIn } | { end: BringEnd } | { wait: number; why?: string; fee?: bigint };

const MIN = 60_000;
/** A send nobody can find after this never went out. Ethereum can hold one back for hours when its fees jump. */
const lostAfter = (r: BringIn) => (r.chainId === 1 ? 180 : 10) * MIN;
/** The bridge says it was never paid, though the wallet's number is used: past this it is said as it is. */
const UNPAID_AFTER = 30 * MIN;
/** Still crossing after this: said, and it goes on. */
const SLOW_AFTER = 15 * MIN;
/** An add with no answer this long after it began is over, one way or the other. */
const ADD_OVER = 10 * MIN;

const maybe = (e: unknown) => /may still go through/i.test(e instanceof Error ? e.message : String(e));
const UNSEEN = "Nobody can say yet whether it went out. Look at your Gloam wallet's balance before you try again.";
const words = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong. It carries on by itself.');

export async function nextStep(r: BringIn, d: FollowDeps, known: readonly string[] = []): Promise<Step> {
  const at = d.now();
  const move = async (change: Partial<BringIn>): Promise<Step> => {
    const next = { ...r, ...change, since: at };
    await d.keep(next);
    return { go: next };
  };

  const never: Step = { end: { state: 'never', why: "It didn't go through, so nothing left your wallet." } };
  const old = at - r.at;
  const slow = (wait: number): Step => ({ wait, ...(at - r.since > SLOW_AFTER ? { why: 'This is taking longer than usual. It carries on by itself.' } : {}) });

  if (r.stage === 'sending' || r.stage === 'sent') {
    if (!isOrder(r)) {
      // Straight from Base or Ethereum: the wallet's own transaction is the burn.
      if (r.sent) {
        const receipt = await d.receipt(r, r.sent);
        if (receipt === 'reverted') return never;
        if (receipt) return move({ stage: 'burned', burn: r.sent });
      } else {
        // The wallet never said whether it went out.
        const hash = await d.findBurn(r, known);
        if (hash) return move({ stage: 'burned', sent: hash, burn: hash });
      }
      if (old <= lostAfter(r)) return slow(r.sent ? 2_000 : 6_000);
      if (r.sent && (await d.numberUsed(r))) return { end: { state: 'unsure', why: UNSEEN } };
      return never;
    }
    if (r.sent && (await d.receipt(r, r.sent)) === 'reverted') return never;
    const o = await d.order(r.id);
    if (!o) return slow(4_000);
    if (o.stage === 'refunded') return { end: { state: 'back', why: "The bridge couldn't take it, so it went back to your Gloam wallet." } };
    if (o.stage === 'failed') return { end: { state: 'back', why: "The bridge couldn't finish it. Look in your Gloam wallet: it is where it was, or on Base." } };
    if (o.stage === 'done' && o.tx && /^0x[0-9a-fA-F]{64}$/.test(o.tx)) return move({ stage: 'burned', burn: o.tx.toLowerCase() });
    if (o.stage !== 'waiting') return r.stage === 'sending' ? move({ stage: 'sent' }) : slow(3_000);
    // The bridge hasn't seen it paid.
    if (old > lostAfter(r) && !(await d.numberUsed(r))) return never;
    if (old > UNPAID_AFTER && !(r.sent && (await d.receipt(r, r.sent)) === 'success')) return { end: { state: 'unsure', why: UNSEEN } };
    return slow(r.sent ? 3_000 : 6_000);
  }

  if (r.stage === 'burned') {
    const s = await d.signed(r);
    // An order whose last step couldn't run pays the wallet on Base instead.
    if (s === 'none' && (!isOrder(r) || at - r.since < 2 * MIN)) return slow(5_000);
    if (s === 'none') return { end: { state: 'back', why: 'It landed as USDC in your Gloam wallet on Base instead of on Starknet.' } };
    if (!s) return slow(3_000);
    let got: Received;
    try {
      got = await d.receive(r, s);
    } catch (e) {
      return { wait: 20_000, why: words(e) };
    }
    if (got.state === 'landed') return move({ stage: 'landed', landed: got.amount.toString(), approved: true });
    if (got.state === 'already') {
      // Handed over before, by an answer that got lost or by someone else: the money is there.
      const there = await d.onAccount(r);
      const mine = got.minted < there ? got.minted : there;
      if (mine > 0n) return move({ stage: 'landed', landed: mine.toString(), approved: false });
      // Only this account can move it from there, and the one place it goes is the private balance.
      const fees = BigInt(r.fee) + BigInt(r.addFee);
      return at - r.since > 2 * MIN ? { end: { state: 'private', got: got.minted > fees ? got.minted - fees : 0n } } : { wait: 6_000 };
    }
    if (got.state === 'expired') {
      await d.signAgain(s.nonce);
      return { wait: 8_000 };
    }
    return { wait: 60_000, why: "Gloam's fee went up since you sent it.", fee: got.fee };
  }

  if (r.stage === 'landed') {
    const amount = BigInt(r.landed!);
    const adding = { ...r, stage: 'adding' as const, since: at };
    await d.keep(adding);
    try {
      const done = await d.add(adding, amount, r.approved === true);
      return { end: { state: 'private', got: amount - done.fee } };
    } catch (e) {
      return { end: maybe(e) ? { state: 'unsure', why: words(e) } : { state: 'public', why: words(e) } };
    }
  }

  // adding: the app closed while it was being made private.
  const there = await d.onAccount(r);
  const amount = BigInt(r.landed!);
  if (there < amount) return { end: { state: 'private', got: amount - BigInt(r.addFee) } };
  return at - r.since > ADD_OVER ? { end: { state: 'public', why: 'It is on your Starknet account, not private yet.' } } : { wait: 10_000 };
}

/** Longest gap between tries when steps keep failing. */
const SLOWEST = 2 * MIN;

/**
 * Steps until it ends. `changed` hears every new record and every reason it is
 * stuck (null once it moves again). Stops quietly when `live` says so.
 */
export async function follow(
  start: BringIn,
  d: FollowDeps,
  o: { live: () => boolean; known: () => readonly string[]; changed: (r: BringIn, stuck: { why: string; fee?: bigint } | null) => void; sleep: (ms: number) => Promise<unknown> },
): Promise<BringEnd | null> {
  let r = start;
  let failed = 0;
  while (o.live()) {
    let step: Step;
    try {
      step = await nextStep(r, d, o.known());
      failed = 0;
    } catch {
      // A read that didn't answer: asked again, a little later each time.
      failed++;
      step = { wait: Math.min(SLOWEST, 3_000 * 2 ** Math.min(failed, 6)), ...(failed >= 4 ? { why: 'The network is slow to answer. It carries on by itself.' } : {}) };
    }
    if ('end' in step) return step.end;
    if ('go' in step) {
      r = step.go;
      o.changed(r, null);
      continue;
    }
    o.changed(r, step.why ? { why: step.why, ...(step.fee === undefined ? {} : { fee: step.fee }) } : null);
    await o.sleep(step.wait);
  }
  return null;
}
