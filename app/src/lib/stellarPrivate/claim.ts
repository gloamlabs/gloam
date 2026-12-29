/**
 * Paying a claim link on Stellar (./claimLink), claiming it, and taking it
 * back. Pure but for what is passed in, so
 * scripts/selftest-stellar-claim-links.mts runs it against a hand-built vault;
 * scripts/stellar-claim-testnet.mts runs it against the real one on testnet.
 *
 *  - Paying it is an ordinary private payment to the link's one-time account.
 *    It is written down before it goes (payLink), so a closed tab comes back to
 *    what became of it, and a link is given out only once its payment is on chain.
 *  - Claiming it is one move: the claimer spends what the link holds straight
 *    into a note only their own account can make (keys.ts secured, flow.ts
 *    "claim"). From then on nobody who holds the link can touch it, the sender
 *    included. Two people at once: the vault spends a note once, so one gets it.
 *  - Taking it back is the same move, by the sender into their own account.
 *
 * On the explorer a payment, a claim and a take back look alike: a private
 * payment, with no account and no amount.
 */
import type { History } from "./history";
import { openAccount, type Keys } from "./keys";
import type { Note } from "./note";
import type { StellarVault } from "./deployment";
import { claimSeed, lockedClaimBody, newClaimSecret } from "./claimLink";
import { hasPhrase } from "../claimLock";
import type { Proven } from "./flow";
import { RelayRefused } from "./relayClient";
import { NAME_MAX, secretOf, type LinkPayment, type SentLink, type SentLinksStore } from "./sentLinks";
import { WalletError } from "../stellarWallet";

export const LINK_GONE = "This link is empty now. It was claimed, or taken back by the person who sent it. If you just claimed it, it's in your private balance.";
/** Said when Finish finds the link already paid. */
export const LINK_PAID = "This link was paid after all. Nothing was sent now.";
export const LINK_NOT_READY = "Nothing has arrived in this link yet. If it was just sent, check again in a minute.";

/**
 * How long after it is handed over a payment could still land: the request, the relay's own limit
 * and the minute its transaction stays valid, with some to spare (payroll.ts waits as long).
 */
export const COULD_LAND_MS = 7 * 60_000;

/** The one-time account a link opens on `vault`. */
export function linkAccount(secret: Uint8Array, vault: StellarVault): Keys {
  const seed = claimSeed(secret, vault.network);
  try {
    return openAccount(seed, vault);
  } finally {
    seed.fill(0);
  }
}

/** What a link holds now. `used`: it was paid once and holds nothing any more. */
export type Holding = { notes: readonly Note[]; amount: bigint; used: boolean };
const sum = (notes: readonly Note[]) => notes.reduce((s, n) => s + n.amount, 0n);

/** Read a link from the vault's whole history, as any account reads its own. */
export async function readHolding(link: Keys, history: History, asset: string, signal?: AbortSignal): Promise<Holding> {
  const v = await link.replayAsync(history, signal);
  const notes = [...v.notes, ...v.incoming].filter((n) => n.asset === asset);
  return { notes, amount: sum(notes), used: !notes.length && v.activity.some((a) => a.label === "Received" && a.asset === asset) };
}

/** What Receive says about a link before anyone taps Claim, or null while it holds money. */
export const holdingMessage = (h: Holding): string | null => (h.notes.length ? null : h.used ? LINK_GONE : LINK_NOT_READY);

/** Where a link this account sent stands. `checking`: a payment went out and could still land. */
export type Standing = { at: "waiting" | "used" | "checking" | "not paid"; notes: readonly Note[] };

/** The same for a link this account sent, which knows its payments: only those are opened, so a long list stays quick. */
export function standing(l: SentLink, vault: StellarVault, history: History, now: number): Standing {
  const paid = new Set(l.tries.map((t) => BigInt(t.payment)));
  const events = history.events.filter((e) => paid.has(e.leaves[0]!));
  if (!events.length) {
    const open = l.tries.some((t) => now - t.at < COULD_LAND_MS && !t.nullifiers.some((n) => history.spent.has(BigInt(n))));
    return { at: open ? "checking" : "not paid", notes: [] };
  }
  const { incoming } = linkAccount(secretOf(l), vault).replay({ ...history, events, memos: history.memos.filter((m) => paid.has(m.commitment)), withdrawals: [] });
  return { at: incoming.length ? "waiting" : "used", notes: incoming };
}

/**
 * A link that reads as not paid, with any payment this browser doesn't know of: the same person's
 * other device may have finished it (linkBackup.ts). Found by opening the link, as whoever claims it
 * does, so it is asked only before one is called not paid or paid again.
 */
export async function withFound(l: SentLink, vault: StellarVault, history: History, signal?: AbortSignal): Promise<SentLink> {
  const { activity } = await linkAccount(secretOf(l), vault).replayAsync(history, signal);
  const known = new Set(l.tries.map((t) => t.payment));
  const found = activity.flatMap((a) => (a.label === "Received" && a.record && !known.has(String(a.record[1])) ? [String(a.record[1])] : []));
  return found.length ? { ...l, tries: [...l.tries, ...found.map((payment) => ({ payment, nullifiers: [], at: l.createdAt }))] } : l;
}

/** The link as the vault says it is: a payment that landed after all, one that was claimed, or one taken back. */
export function settledLink(l: SentLink, at: Standing["at"], history: History): SentLink {
  if (at === "waiting") return l.state === "paid" ? l : { ...l, state: "paid" };
  if (at !== "used" || l.state === "used") return l;
  const back = l.back !== undefined && history.events.some((e) => e.leaves[0] === BigInt(l.back!));
  return { ...l, state: "used", ...(back ? { takenBack: true } : {}) };
}

/** A new link, not paid and not written down yet. The phrase locks it here and goes no further. */
export async function newLink(vault: StellarVault, o: { amount: bigint; name: string; phrase?: string }, now = Date.now()): Promise<SentLink> {
  const secret = newClaimSecret();
  const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  try {
    return {
      v: 1,
      id: hex(crypto.getRandomValues(new Uint8Array(8))),
      createdAt: now,
      secret: hex(secret),
      amount: o.amount.toString(),
      name: o.name.replace(/\s+/g, " ").trim().slice(0, NAME_MAX),
      state: "new",
      tries: [],
      ...(hasPhrase(o.phrase) ? { locked: await lockedClaimBody(vault, o.amount, secret, o.phrase) } : {}),
    };
  } finally {
    secret.fill(0);
  }
}

/**
 * Pay `l`: written down first, each payment before it goes out, and marked paid once it is on
 * chain. `pay` makes one private payment and calls `proved` before it is sent (if that throws,
 * nothing is sent). A link nothing was ever sent for is forgotten when it fails; any other stays,
 * one the relay tried and failed to pay included, and the vault says later whether it was paid.
 *
 * `again`, for a link that is being finished: the link with every payment the vault has for it by
 * then (withFound), read when the proof is ready. The same person's other device may have paid it
 * since they pressed Finish, and two payments would both be the claimer's. One sent at the same
 * moment spends the same money, so the vault takes only one of them.
 */
export async function payLink(
  store: Pick<SentLinksStore, "save" | "edit" | "remove">,
  l: SentLink,
  vault: StellarVault,
  pay: (tag: string, amount: bigint, proved: (move: Proven) => Promise<void>) => Promise<unknown>,
  now: () => number = Date.now,
  again?: (l: SentLink) => Promise<SentLink>
): Promise<SentLink> {
  const kept = async (write: () => Promise<void>) => {
    await write().catch(() => {
      throw new WalletError("This browser couldn’t keep the link, so nothing was sent. Free some space, or allow storage for this site, and try again.");
    });
  };
  let tries = l.tries;
  /** Change this link's payments, on the copy that is stored: another tab may have moved it on. */
  const write = async (change: (was: LinkPayment[]) => LinkPayment[]) => {
    let there = false;
    await store.edit(l.id, (x) => {
      there = true;
      tries = change(x.tries);
      return { ...x, tries };
    });
    if (there) return;
    tries = change(tries);
    await store.save({ ...l, tries });
  };
  await kept(() => store.save(l));
  let last: string | null = null;
  try {
    await pay(linkAccount(secretOf(l), vault).tag, BigInt(l.amount), async (move) => {
      const payment = String(move.payment);
      const there = again && (await again({ ...l, tries }));
      if (there && there.tries.length > tries.length) {
        const found = there.tries.slice(tries.length);
        await write((was) => [...was, ...found.filter((f) => !was.some((t) => t.payment === f.payment))]).catch(() => {});
        throw new WalletError(LINK_PAID);
      }
      await kept(() => write((was) => [...was, { payment, nullifiers: move.nullifiers.map(String), at: now() }]));
      last = payment;
    });
  } catch (e) {
    // The relay said no before sending: that payment doesn't exist.
    if (e instanceof RelayRefused && last) await write((was) => was.filter((t) => t.payment !== last)).catch(() => {});
    // The link's secret is the only key to what it holds. Once the relay had a payment for it and
    // failed to send that, the link stays, not paid: whoever finishes it looks in it first (withFound).
    const handed = last !== null && e instanceof RelayRefused && e.code === "relay_failed";
    if (!tries.length && !handed) await store.remove(l.id).catch(() => {});
    throw e;
  }
  // It is paid, whether or not this last note of it is kept: the vault says so on the next read.
  await store.edit(l.id, (x) => ({ ...x, state: x.state === "used" ? "used" : "paid" })).catch(() => {});
  return { ...l, tries, state: "paid" };
}
