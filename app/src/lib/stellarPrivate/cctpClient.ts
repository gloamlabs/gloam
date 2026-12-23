/**
 * USDC between Stellar and other networks, in the browser (cctp.ts says the whole flow).
 *
 * Out: the cash out pays the exit (makeExit gives its address once the note it spends is known),
 * then sendOn asks Gloam's relay to send the exit on, and followOut reads Circle until the money
 * is there. A closed tab loses nothing. The relay sends the exit on by itself after the cash out;
 * if that didn't happen, openExits finds it the next time the account opens, on any device: the
 * vault's own history names the exits this account paid, USDC says which still hold money, and the
 * terms come from this browser, from Gloam's server, or from the person (findLost). None is
 * believed until it makes that exact address with this account's own salt.
 *
 * In: the burn is kept here the moment the wallet gives its transaction (keepPendingIn), and
 * deliverIn carries it to the Stellar wallet. Only public things are kept: a transaction, an
 * amount and a public address. Circle's message stays good, so it can be carried on any time.
 *
 * Nothing here says "sent" or "arrived" before the chain or Circle did.
 */
import { bytesToHex, evmToBytes32, hexToBytes, type CctpSource } from "../cctp";
import { SCREEN_BLOCKED_MESSAGE } from "../screening";
import { screenWallets } from "../screeningClient";
import { runCipher, sealedList, type RunStorage } from "../starknetPrivacy/payrollStore";
import { stellarNet } from "../stellarNet";
import { WalletError } from "../stellarWallet";
import { CCTP_INFO_OFF, CCTP_PATHS, CCTP_STELLAR_DOMAIN, MAX_EXIT_FEE, UNIT, chainByDomain, forwardFeeOf, maxFeeStands, outCosts, stellarCctp, type StellarCctp, type StellarCctpInfo } from "./cctp";
import { checkExit, encodeExit, exitAddress, exitHook, exitSalt, findExit, parseExit, type ExitTerms, type WireExit } from "./cctpOut";
import { contractBalances, exitRows } from "./flow";
import type { Keys } from "./keys";
import type { Note } from "./note";
import { RelayRefused, httpRelay, type StellarRelay } from "./relayClient";

/** One of Gloam's routes said no. `code` is its word for why. */
export class CctpRefused extends WalletError {
  constructor(message: string, readonly code: string) { super(message); }
}

type Fetcher = typeof fetch;
/** What the engine reaches out with: the page's own, or a self-test's. */
export type Reach = { fetcher?: Fetcher; sleep?: (ms: number) => Promise<void>; now?: () => number };
const reach = (r: Reach) => ({
  fetcher: r.fetcher ?? ((...a: Parameters<Fetcher>) => fetch(...a)) as Fetcher,
  sleep: r.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms))),
  now: r.now ?? Date.now,
});

/** Longer than any route takes: the slowest waits for Stellar. */
const ANSWER_MS = 170_000;

/** One ask of a route: its answer, or CctpRefused. "no_answer" when it didn't say. */
async function ask(fetcher: Fetcher, path: string, body?: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetcher(path, {
    cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(ANSWER_MS),
    ...(body ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
  }).catch(() => null);
  const said = (res ? await res.json().catch(() => null) : null) as ({ ok?: boolean; error?: { code?: unknown; message?: unknown } } & Record<string, unknown>) | null;
  if (res?.ok && said?.ok === true) return said;
  const { code, message } = said?.error ?? {};
  if (typeof code === "string" && typeof message === "string") throw new CctpRefused(message, code);
  throw new CctpRefused("Gloam didn’t answer. Your money is safe. Try again in a minute.", "no_answer");
}

/** Answers that can be another one in a moment, so the same thing is asked again. */
const LATER = new Set(["no_answer", "pending", "in_flight", "maybe_sent", "upstream_unavailable", "circle_unavailable", "busy", "rate_limited", "relay_unavailable", "relay_failed", "cctp_expired", "nothing_there"]);

/** Ask until it isn't "later" any more, or `ms` is up (then the last answer is thrown). */
async function until<T>(r: ReturnType<typeof reach>, ms: number, every: number, go: () => Promise<T>, on?: (e: CctpRefused) => T | void): Promise<T> {
  for (const end = r.now() + ms; ;) {
    try {
      return await go();
    } catch (e) {
      if (!(e instanceof CctpRefused) || !LATER.has(e.code)) throw e;
      const done = on?.(e);
      if (done !== undefined) return done as T;
      if (r.now() >= end) throw e;
    }
    await r.sleep(every);
  }
}

/** Circle's fees and what is on, for a page to show. */
export async function readCctpInfo(network: string, r: Reach = {}): Promise<StellarCctpInfo> {
  return ask(reach(r).fetcher, `${CCTP_PATHS.info}?network=${network}`).then((b) => b as unknown as StellarCctpInfo, () => CCTP_INFO_OFF);
}

// ------------------------------------------------------------------ out: who it goes to

/** Where a cash out goes, as the exit's terms name it. `setup`: Circle opens the wallet's USDC account on Solana first. */
export type ExitTo = { dest: CctpSource; recipient: string; hook: string; setup: boolean };

/**
 * The address a person typed, on `dest`: read, checked and screened before anything is proved.
 * To Solana it is the wallet's USDC account, worked out here and never taken from the server.
 */
export async function exitTo(cctp: StellarCctp, dest: CctpSource, text: string, r: Reach = {}): Promise<ExitTo> {
  const { fetcher } = reach(r);
  const typed = text.trim();
  let to: ExitTo;
  if (dest.kind === "evm") {
    if (!/^0x[0-9a-fA-F]{40}$/.test(typed)) throw new WalletError(`That isn’t an address on ${dest.name}.`);
    to = { dest, recipient: evmToBytes32(typed).toLowerCase(), hook: exitHook(), setup: false };
  } else {
    const sol = await import("../starknetPrivacy/cctpOutSolana");
    const owner = sol.solanaAddress(typed);
    if (!owner) throw new WalletError(`That isn’t an address on ${dest.name}.`);
    const state = await ask(fetcher, CCTP_PATHS.solanaRecipient, { network: cctp.network, to: owner });
    const account = await sol.solanaUsdcAta(owner);
    if (state.ata !== account) throw new WalletError("Gloam’s answer about that Solana address didn’t match. Nothing was sent.");
    const setup = state.hasAccount !== true;
    to = { dest, recipient: sol.solanaToBytes32(account), hook: exitHook(setup ? hexToBytes(sol.solanaToBytes32(owner)) : null), setup };
  }
  const shape = checkExit({ domain: dest.domain, recipient: to.recipient, hook: to.hook, maxFee: MAX_EXIT_FEE, salt: "" }, cctp);
  if (!shape.ok) throw new WalletError(shape.message);
  // The relay screens it again before it sends.
  if (dest.kind === "evm" && !(await screenWallets([typed])).allowed) throw new WalletError(SCREEN_BLOCKED_MESSAGE);
  return to;
}

/** The address a burn names, for a person to read: the EVM address, or on Solana the wallet (else its USDC account). */
export async function shownRecipient(t: Pick<ExitTerms, "recipient">, dest: CctpSource, setupOwner: string | null): Promise<string> {
  if (dest.kind === "evm") return "0x" + t.recipient.slice(-40);
  return (await import("../starknetPrivacy/cctpOutSolana")).bytes32ToSolana(setupOwner ?? t.recipient);
}

// ------------------------------------------------------------------ out: kept in this browser

/** A cash out to another network, sealed in this browser. It says who was paid, which only this account may read. */
export type SavedExit = {
  /** The exit's address. */
  id: string;
  createdAt: number;
  exit: WireExit;
  /** What the exit was paid, in Stellar's units. */
  net: string;
  /** The address as it was typed. */
  to: string;
  /** The burn that sent it on, once there is one. */
  burn: string | null;
  /** Circle says it is there. */
  done: boolean;
};

const DOMAIN = "gloam/stellar-exits/v1\n";
/** Delivered ones kept, for the activity list and the addresses used before. */
const KEEP_DONE = 60;
const isSaved = (v: unknown): v is SavedExit => {
  const s = v as SavedExit | null;
  return Boolean(s) && typeof s!.id === "string" && Number.isFinite(s!.createdAt) && parseExit(s!.exit) !== null && /^\d+$/.test(s!.net) && typeof s!.to === "string"
    && (s!.burn === null || /^[0-9a-f]{64}$/.test(s!.burn)) && typeof s!.done === "boolean";
};

type Account = Pick<Keys, "tag" | "localKey" | "vault">;

export async function exitStore(keys: Account, storage?: RunStorage) {
  const id = "0x" + keys.tag.slice(keys.tag.lastIndexOf(".") + 1);
  const secret = keys.localKey("exits");
  const cipher = await runCipher(BigInt(bytesToHex(secret)), id, DOMAIN);
  secret.fill(0);
  return sealedList<SavedExit>({
    key: `gloam:stellar-exits:v1:${keys.vault.network}:${id.slice(2)}`,
    cipher, domain: DOMAIN, isItem: isSaved, keep: (s) => !s.done, keepOthers: KEEP_DONE,
    ...(storage ? { storage } : {}),
  });
}
export type ExitStore = Awaited<ReturnType<typeof exitStore>>;

/** Where each cash out made in this browser went, by its exit: what the activity list says instead of that contract. */
export async function sentOut(keys: Account, storage?: RunStorage): Promise<(readonly [string, { to: string; network: string }])[]> {
  const cctp = stellarCctp(keys.vault.network);
  return (await (await exitStore(keys, storage)).load()).flatMap((s) => {
    const dest = chainByDomain(cctp, s.exit.domain);
    return dest ? [[s.id, { to: s.to, network: dest.name }] as const] : [];
  });
}

/** This account's salt for the cash out that spends `nullifier`. */
function saltFor(keys: Account, nullifier: bigint): string {
  const secret = keys.localKey("exit-salt");
  const salt = exitSalt(secret, nullifier);
  secret.fill(0);
  return salt;
}

// ------------------------------------------------------------------ out: the cash out

const factoryOf = (cctp: StellarCctp): string => {
  if (!cctp.exitFactory) throw new WalletError("Cashing out to other networks isn’t on here.");
  return cctp.exitFactory;
};
const addressOf = (cctp: StellarCctp, t: ExitTerms) => exitAddress(factoryOf(cctp), stellarNet(cctp.network).passphrase, t);

/**
 * The exit of one cash out. `to` goes to makeMove, which calls it with the note the cash out
 * spends; `relay` and `proved` go in that last move's request. The record is saved, and reads
 * back, before the relay hears of it: if it can't be, nothing is sent.
 */
export function makeExit(input: { keys: Account; to: ExitTo; typed: string; net: bigint; maxFee: bigint; store: ExitStore } & Reach) {
  const { keys, to, maxFee, store } = input;
  const { fetcher, now } = reach(input);
  const cctp = stellarCctp(keys.vault.network);
  if (input.net <= maxFee) throw new WalletError("That is less than the transfer fee.");
  let made: { terms: ExitTerms; saved: SavedExit } | null = null;
  const get = () => {
    if (!made) throw new WalletError("Nothing was sent. Try again.");
    return made;
  };
  return {
    async to(note: Note): Promise<string> {
      const terms: ExitTerms = { domain: to.dest.domain, recipient: to.recipient, maxFee, hook: to.hook, salt: saltFor(keys, note.nullifier) };
      const shape = checkExit(terms, cctp);
      if (!shape.ok) throw new WalletError(shape.message);
      const id = addressOf(cctp, terms);
      made = { terms, saved: { id, createdAt: now(), exit: encodeExit(terms), net: String(input.net), to: input.typed.trim(), burn: null, done: false } };
      return id;
    },
    relay: (): StellarRelay => ({
      send: (...move) => httpRelay(CCTP_PATHS.out, fetcher, { exit: encodeExit(get().terms) }).send(...move).catch(async (e) => {
        // It said no before anything went out: there is nothing to find later.
        if (e instanceof RelayRefused) await store.remove(get().saved.id).catch(() => {});
        throw e;
      }),
    }),
    proved: () => store.save(get().saved),
    get terms() { return get().terms; },
    get id() { return get().saved.id; },
  };
}
export type MadeExit = ReturnType<typeof makeExit>;

/**
 * A cash out of `value` to `typed` on `dest`: the address checked and Circle's fee asked again,
 * priced, and refused unless at least `arrives` gets there, which is what the person saw. A price
 * that rose a little changes nothing: the fee they saw stands while it still pays for delivery.
 */
export async function planOut(input: { keys: Account; dest: CctpSource; typed: string; value: bigint; arrives: bigint; feeBps: number; store: ExitStore } & Reach) {
  const { keys, dest, typed, value, arrives, feeBps, store, ...r } = input;
  const cctp = stellarCctp(keys.vault.network);
  const [to, info] = await Promise.all([exitTo(cctp, dest, typed, r), readCctpInfo(cctp.network, r)]);
  const forward = forwardFeeOf(info, dest.domain, to.setup);
  if (!forward) throw new WalletError("The transfer fee isn’t available right now. Nothing was sent. Try again in a minute.");
  let costs = outCosts(value, feeBps, forward);
  if (!costs) throw new WalletError("That is less than the transfer fee. Nothing was sent.");
  if (costs.arrives < arrives) {
    const maxFee = costs.net - arrives;
    if (!maxFeeStands(maxFee, forward)) throw new WalletError("The transfer fee just went up. Nothing was sent. Check what arrives and try again.");
    costs = { ...costs, maxFee, arrives };
  }
  return { info, costs, exit: makeExit({ keys, to, typed, net: costs.net, maxFee: costs.maxFee, store, ...r }) };
}

/** How long an exit is asked for before the page stops waiting (the relay carries on by itself). */
const SEND_MS = 150_000;
/** An exit that was paid and reads empty this long has been sent on, by a burn Gloam has no record of. */
const EMPTY_MS = 40_000;

/** Have what waits at the exit sent on. The burn's transaction, or null when it went and isn't known. */
export async function sendOn(keys: Account, terms: ExitTerms, store: ExitStore, r: Reach = {}): Promise<string | null> {
  const io = reach(r);
  const cctp = stellarCctp(keys.vault.network);
  const id = addressOf(cctp, terms);
  const started = io.now();
  const burn = await until<string | null>(io, SEND_MS, 3_000,
    async () => String((await ask(io.fetcher, CCTP_PATHS.send, { network: cctp.network, exit: encodeExit(terms) })).burn),
    (e) => (e.code === "nothing_there" && io.now() - started >= EMPTY_MS ? null : undefined));
  if (burn !== null && !/^[0-9a-f]{64}$/.test(burn)) throw new CctpRefused("Gloam didn’t answer. Your money is safe. Try again in a minute.", "no_answer");
  if (burn) await store.edit(id, (s) => ({ ...s, burn })).catch(() => {});
  return burn;
}

export type OutState = { status: "pending" | "signed" | "delivered"; failed: boolean; mint: string | null };

/** Where Circle says a burn on Stellar is, once. */
export async function lookOut(network: string, burn: string, r: Reach = {}): Promise<OutState> {
  const b = await ask(reach(r).fetcher, `${CCTP_PATHS.message}?network=${network}&domain=${CCTP_STELLAR_DOMAIN}&tx=${burn}`);
  const status = b.status === "delivered" || b.status === "signed" ? b.status : "pending";
  return { status, failed: b.failed === true, mint: typeof b.mint === "string" ? b.mint : null };
}

/** Follow a burn until Circle has delivered it, or `waitMs` is up. It carries on by itself either way. */
export async function followOut(keys: Account, burn: string, exit: string, store: ExitStore, r: Reach & { waitMs?: number } = {}): Promise<OutState> {
  const io = reach(r);
  let last: OutState = { status: "pending", failed: false, mint: null };
  for (const end = io.now() + (r.waitMs ?? 4 * 60_000); ;) {
    // One look that fails is asked again, never an answer.
    last = await lookOut(keys.vault.network, burn, r).catch(() => last);
    if (last.status === "delivered") await store.edit(exit, (s) => ({ ...s, burn, done: true })).catch(() => {});
    if (last.status === "delivered" || last.failed || io.now() >= end) return last;
    await io.sleep(3_000);
  }
}

/** Have an exit sent on and follow it. `gone` is told once it has a burn, or went without one Gloam knows. */
export async function carryOut(keys: Account, terms: ExitTerms, store: ExitStore, gone: (burn: string | null) => void, r: Reach & { waitMs?: number } = {}): Promise<{ burn: string | null; delivered: boolean }> {
  const burn = await sendOn(keys, terms, store, r);
  gone(burn);
  const seen = burn ? await followOut(keys, burn, addressOf(stellarCctp(keys.vault.network), terms), store, r) : null;
  return { burn, delivered: seen?.status === "delivered" };
}

// ------------------------------------------------------------------ out: found again

/** Money of this account's at an exit, not sent on yet. */
export type WaitingExit = {
  exit: string;
  amount: bigint;
  nullifier: bigint;
  /** Null: neither this browser nor Gloam knows where it was going, so the person says (findLost). */
  terms: ExitTerms | null;
  dest: CctpSource | null;
  to: string | null;
};

type Chain = { rows: typeof exitRows; balances: typeof contractBalances };

/** The account's exits that still hold money, newest first, read from the chain. */
export async function openExits(keys: Keys, store: ExitStore, r: Reach & { chain?: Chain; signal?: AbortSignal } = {}): Promise<WaitingExit[]> {
  const cctp = stellarCctp(keys.vault.network);
  if (!cctp.exitFactory || keys.address !== null) return [];
  const chain = r.chain ?? { rows: exitRows, balances: contractBalances };
  const rows = (await chain.rows(keys, "USDC", r.signal)).slice(0, 200);
  if (!rows.length) return [];
  const held = await chain.balances(keys.vault, "USDC", rows.map((x) => x.exit), r.signal);
  const saved = await store.load();
  const { fetcher } = reach(r);
  const found = await Promise.all(rows.map(async (row): Promise<WaitingExit | null> => {
    const amount = held.get(row.exit) ?? 0n;
    if (amount < UNIT) return null;
    const salt = saltFor(keys, row.nullifier);
    // Whoever says them, the terms are this account's only if they make this address with its own salt.
    const mine = (t: ExitTerms | null) => (t && t.salt === salt && addressOf(cctp, t) === row.exit ? t : null);
    let terms = mine(parseExit(saved.find((s) => s.id === row.exit)?.exit));
    if (!terms) terms = mine(parseExit(await ask(fetcher, CCTP_PATHS.send, { network: cctp.network, address: row.exit }).then((b) => b.exit, () => null)));
    const base = { exit: row.exit, amount, nullifier: row.nullifier };
    const shape = terms && checkExit(terms, cctp);
    if (!terms || !shape?.ok) return { ...base, terms: null, dest: null, to: null };
    // What a burn leaves behind in the 7th decimal, or came later and is under Circle's fee, can't be sent.
    if (amount - (amount % UNIT) <= terms.maxFee) return null;
    return { ...base, terms, dest: shape.dest, to: await shownRecipient(terms, shape.dest, shape.setupOwner) };
  }));
  return found.filter((x) => x !== null);
}

/** Cash outs sent on from this browser that Circle hasn't been seen to deliver. */
export async function onTheirWay(keys: Account, store: ExitStore): Promise<{ saved: SavedExit; dest: CctpSource }[]> {
  const cctp = stellarCctp(keys.vault.network);
  return (await store.load()).flatMap((s) => {
    const dest = chainByDomain(cctp, s.exit.domain);
    return s.burn && !s.done && dest ? [{ saved: s, dest }] : [];
  });
}

/**
 * The terms of an exit nobody has a record of, from the network and address the person says it
 * was going to. The salt comes from the account's keys; Circle's fee that day is tried step by step.
 */
export async function findLost(keys: Account, row: Pick<WaitingExit, "exit" | "nullifier">, to: { dest: CctpSource; typed: string }): Promise<ExitTerms | null> {
  const cctp = stellarCctp(keys.vault.network);
  const typed = to.typed.trim();
  const places: { domain: number; recipient: string; hook: string }[] = [];
  if (to.dest.kind === "evm") {
    if (!/^0x[0-9a-fA-F]{40}$/.test(typed)) throw new WalletError(`That isn’t an address on ${to.dest.name}.`);
    places.push({ domain: to.dest.domain, recipient: evmToBytes32(typed).toLowerCase(), hook: exitHook() });
  } else {
    const sol = await import("../starknetPrivacy/cctpOutSolana");
    const owner = sol.solanaAddress(typed);
    if (!owner) throw new WalletError(`That isn’t an address on ${to.dest.name}.`);
    const recipient = sol.solanaToBytes32(await sol.solanaUsdcAta(owner));
    // Its USDC account may have been opened by that very cash out, or before it.
    places.push({ domain: to.dest.domain, recipient, hook: exitHook() }, { domain: to.dest.domain, recipient, hook: exitHook(hexToBytes(sol.solanaToBytes32(owner))) });
  }
  return findExit({ factory: factoryOf(cctp), passphrase: stellarNet(cctp.network).passphrase, address: row.exit, salt: saltFor(keys, row.nullifier), to: places });
}

// ------------------------------------------------------------------ in

/** A burn on another network on its way to a Stellar wallet. Everything in it is public. */
export type PendingIn = { domain: number; chainId: number; tx: string; /** Circle's units. */ amount: string; to: string; at: number };

const IN_KEY = (network: string) => `gloam:stellar:cctp-in:v1:${network}`;
type Store = Pick<Storage, "getItem" | "setItem">;
const local = (): Store | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

export function pendingIns(network: string, storage: Store | null = local()): PendingIn[] {
  try {
    const all = JSON.parse(storage?.getItem(IN_KEY(network)) ?? "[]") as unknown;
    if (!Array.isArray(all)) return [];
    return all.filter((p): p is PendingIn => Boolean(p) && Number.isSafeInteger(p.domain) && Number.isSafeInteger(p.chainId) && typeof p.tx === "string" && p.tx.length > 60
      && /^\d+$/.test(String(p.amount)) && /^G[A-Z2-7]{55}$/.test(String(p.to)) && Number.isFinite(p.at));
  } catch {
    return [];
  }
}
const writeIns = (network: string, list: PendingIn[], storage: Store | null) => {
  try {
    storage?.setItem(IN_KEY(network), JSON.stringify(list.slice(-20)));
  } catch {
    /* storage off: its transaction can be pasted instead */
  }
};
export function keepPendingIn(network: string, p: PendingIn, storage: Store | null = local()): void {
  writeIns(network, [...pendingIns(network, storage).filter((x) => x.tx !== p.tx), p], storage);
}
export function dropPendingIn(network: string, tx: string, storage: Store | null = local()): void {
  writeIns(network, pendingIns(network, storage).filter((x) => x.tx !== tx), storage);
}

/** How long the page waits for Circle before it says it is still on its way: well past Circle's own times. */
export const circleWaitMs = (source: Pick<CctpSource, "attestSeconds">) => Math.max(10 * 60_000, source.attestSeconds * 30_000);
const DELIVER_MS = 4 * 60_000;
/** How long a transaction someone typed in may stay unknown to Circle before the page says so. */
const UNSEEN_MS = 90_000;

/**
 * Carry a burn to the Stellar wallet it names. Steps: 0 waiting for Circle, 1 arriving on Stellar.
 * What landed, in Stellar's units. Asking again after it landed answers the same.
 * `pasted`: a transaction someone typed in, so nothing says it was sent (`seen`) until Circle has it.
 */
export async function deliverIn(network: string, p: Pick<PendingIn, "domain" | "tx"> & { pasted?: boolean }, source: CctpSource, step: (at: 0 | 1, seen: boolean) => void, r: Reach = {}): Promise<{ amount: bigint; to: string; hash: string | null }> {
  const io = reach(r);
  const look = () => ask(io.fetcher, `${CCTP_PATHS.message}?network=${network}&domain=${p.domain}&tx=${encodeURIComponent(p.tx)}`);
  if (p.pasted) {
    step(0, false);
    await until(io, UNSEEN_MS, 3_000, async () => {
      if ((await look()).unseen) throw new CctpRefused(`No USDC transfer to Stellar has shown up in that transaction on ${source.name}. Check it, and the network. If it was just sent, try again in a few minutes.`, "pending");
    });
  }
  step(0, true);
  try {
    await until(io, circleWaitMs(source), 3_000, async () => {
      const b = await look();
      if (b.status !== "signed") throw new CctpRefused("Circle hasn’t signed this transfer yet. It is still on its way: come back here and it carries on.", "pending");
    });
    step(1, true);
    const b = await until(io, DELIVER_MS, 4_000, () => ask(io.fetcher, CCTP_PATHS.receive, { network, domain: p.domain, tx: p.tx }));
    if (typeof b.amount !== "string" || !/^[1-9]\d{0,18}$/.test(b.amount) || typeof b.to !== "string") throw new CctpRefused("Gloam didn’t answer. Your money is safe. Try again in a minute.", "no_answer");
    return { amount: BigInt(b.amount), to: b.to, hash: typeof b.hash === "string" ? b.hash : null };
  } catch (e) {
    if (e instanceof CctpRefused && LATER.has(e.code) && e.code !== "pending") throw new CctpRefused("It is still on its way to Stellar. Come back here and it carries on.", e.code);
    throw e;
  }
}
