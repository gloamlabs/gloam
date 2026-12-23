/**
 * Gloam on Stellar: `@gloamtrade/sdk/stellar`.
 *
 * Open a private account from a wallet's signature, read its balance, accept what it was paid, pay
 * someone, pay a team of up to 25 in one transaction, and cash out. Proofs are made here, on this
 * machine; Gloam's relay sends them and pays the network fee, so the account never needs XLM. What
 * it hides and shows: STELLAR_PRIVACY (src/stellarInfo.ts).
 *
 * Needs `@stellar/stellar-sdk`. The engine (src/stellar/) is a copy of the Gloam app's, so an
 * account opened here is the one the app opens for that wallet.
 *
 * NOT OPEN ON MAINNET YET: until Gloam pins a mainnet vault, opening a mainnet account throws
 * StellarOffError.
 *
 * Money only reaches an account by being paid privately (from the Gloam app, say) for now: adding
 * from a public Stellar wallet is in the app.
 */
import { seedSignedTwice } from "./stellar/account.js";
import { ChainRejected } from "./stellar/confirmation.js";
import { currentVault, type StellarSymbol, type StellarVault } from "./stellar/deployment.js";
import { evmSignatureBytes } from "./stellar/evmSignature.js";
import { canReceive, cashOutFee, cashOutFeeBps, display, execute, statement, type Intent, type Request } from "./stellar/flow.js";
import { openAccount, recipient, type Keys } from "./stellar/keys.js";
import { makeMove, movesBefore, type Move } from "./stellar/moves.js";
import { MAX_LINES, MAX_LINE_AMOUNT } from "./stellar/payrollMessage.js";
import type { Circuit } from "./stellar/pins.js";
import { loadFiles, proveLocal } from "./stellar/proofEngine.js";
import { httpRelay, RelayRefused } from "./stellar/relayClient.js";
import { setStellarSite, stellarNet } from "./stellar/stellarNet.js";
import { WalletError, validateAddress } from "./stellar/stellarWallet.js";
import { GLOAM_STELLAR_BASE_URL, stellarExplorerTx, type StellarNetworkKey } from "./stellarInfo.js";

export * from "./stellarInfo.js";

// ------------------------------------------------------------------ errors

/** Something went wrong. `maybeSent`: money may still move, so read the balance before trying again. */
export class StellarError extends Error {
  constructor(message: string, readonly code: string, readonly maybeSent = false) {
    super(message);
    this.name = new.target.name;
  }
}
/** Gloam on Stellar is off for this network. Nothing was sent. */
export class StellarOffError extends StellarError {}

const RELAY_OFF = new Set(["off", "relay_off"]);

/** Any error as a StellarError. One this module didn't make says money may have moved only when it can have. */
export function asStellarError(e: unknown, sending = false): StellarError {
  if (e instanceof StellarError) return e;
  const message = e instanceof Error ? e.message : String(e);
  if (e instanceof RelayRefused) return RELAY_OFF.has(e.code) ? new StellarOffError(message, e.code) : new StellarError(message, e.code);
  if (e instanceof ChainRejected) return new StellarError(message, "rejected");
  return new StellarError(message, sending ? "unconfirmed" : e instanceof WalletError ? "refused" : "failed", sending);
}

// ------------------------------------------------------------------ the account

export interface StellarOptions {
  network?: StellarNetworkKey;
  /** Where Gloam's routes and proof files are. One for the whole process: the last account opened sets it. */
  baseUrl?: string;
}
/** A wallet that signs a text (EIP-191), as a viem local account or wallet client does. */
export interface StellarMainWallet { signMessage(args: { message: string }): Promise<string> }

type State = { keys: Keys; vault: StellarVault; base: string; queue: Promise<unknown>; files: Map<Circuit, ReturnType<typeof loadFiles>>; relay: ReturnType<typeof httpRelay> };
// The keys live here and never on the account, so printing or serialising one can't show them.
const states = new WeakMap<GloamStellarAccount, State>();

export interface GloamStellarAccount {
  readonly network: StellarNetworkKey;
  readonly index: number;
  /** The private address someone pays (gs1. or gst1., about 1,700 characters). */
  readonly address: string;
}

const site = (baseUrl?: string) => {
  const base = (baseUrl ?? GLOAM_STELLAR_BASE_URL).replace(/\/+$/, "");
  if (!/^https:\/\/[^/?#]+$/.test(base) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base)) throw new StellarError("baseUrl must be an https origin.", "bad_input");
  return base;
};

function vaultOn(network: StellarNetworkKey): StellarVault {
  const vault = currentVault(network);
  if (!vault) throw new StellarOffError("Gloam isn't open on Stellar mainnet yet. Nothing was sent.", "off");
  return vault;
}

/**
 * Open the private account `index` of `wallet`: the same one the Gloam app opens for it. The wallet
 * signs a fixed text twice, because one that signs differently each time could never open it again.
 */
export async function openStellarAccount(input: StellarOptions & { wallet: StellarMainWallet; index?: number }): Promise<GloamStellarAccount> {
  const { network = "mainnet", index = 0 } = input;
  const base = site(input.baseUrl), vault = vaultOn(network);
  const sign = async (message: string) => evmSignatureBytes(await input.wallet.signMessage({ message }));
  const seed = await seedSignedTwice(sign, index, async () => true).catch((e) => { throw asStellarError(e); });
  try {
    setStellarSite(base);
    const keys = openAccount(seed, vault);
    const account: GloamStellarAccount = Object.freeze({ network, index, address: keys.tag });
    states.set(account, { keys, vault, base, queue: Promise.resolve(), files: new Map(), relay: httpRelay(`${base}/api/stellar/relay`) });
    return account;
  } finally {
    seed.fill(0);
  }
}

/** Forget an account's keys. It can't be used after. */
export const closeStellarAccount = (account: GloamStellarAccount): void => { states.delete(account); };

function live(account: GloamStellarAccount): State {
  const s = states.get(account);
  if (!s) throw new StellarError("This Stellar account was closed. Open it again.", "closed");
  return s;
}

/** Whether `to` is a whole private address on `network`. */
export function isStellarPrivateAddress(to: string, network: StellarNetworkKey = "mainnet"): boolean {
  const vault = currentVault(network);
  if (!vault) return false;
  try { recipient(to, vault); return true; } catch { return false; }
}

// ------------------------------------------------------------------ reading

export interface StellarRelayStatus { reachable: boolean; on: boolean; funded: boolean; relayer: string | null }

/** Whether Gloam's relay sends on `network` now. Never throws. */
export async function stellarRelayStatus(options: StellarOptions = {}): Promise<StellarRelayStatus> {
  const { network = "mainnet" } = options;
  const off = { on: false, funded: false, relayer: null };
  try {
    const res = await fetch(`${site(options.baseUrl)}/api/stellar/relay`, { signal: AbortSignal.timeout(20_000) });
    const body = await res.json() as { ok?: unknown; networks?: { network?: unknown; vault?: unknown; on?: unknown; funded?: unknown; relayer?: unknown }[] };
    if (!res.ok || body?.ok !== true || !Array.isArray(body.networks)) return { reachable: false, ...off };
    // A relay on another vault than this version knows can't send for it.
    const row = body.networks.find((n) => n.network === network && n.vault === currentVault(network)?.contract);
    return { reachable: true, on: row?.on === true, funded: row?.funded === true, relayer: typeof row?.relayer === "string" ? row.relayer : null };
  } catch {
    return { reachable: false, ...off };
  }
}

/** A payment waiting to be accepted. */
export interface StellarIncoming { readonly id: string; readonly amount: bigint }
export interface StellarBalance {
  /** What can be paid on or cashed out, in base units (7 decimals). */
  balance: bigint;
  /** Received, not accepted: whoever sent it can still take it back. */
  waiting: StellarIncoming[];
}
type AssetInput = { asset?: StellarSymbol };

const contractOf = (s: State, symbol: StellarSymbol) => {
  const contract = s.vault.assets[symbol];
  if (!contract) throw new StellarError(`Gloam doesn't take ${symbol} on ${stellarNet(s.vault.network).label}.`, "bad_input");
  return contract;
};

/** The account's private balance, found and read on this machine. */
export async function stellarBalance(account: GloamStellarAccount, input: AssetInput & { signal?: AbortSignal } = {}): Promise<StellarBalance> {
  const s = live(account), asset = contractOf(s, input.asset ?? "USDC");
  const view = await statement(s.keys, input.signal).catch((e) => { throw asStellarError(e); });
  return {
    balance: view.notes.filter((n) => n.asset === asset).reduce((sum, n) => sum + n.amount, 0n),
    waiting: view.incoming.filter((n) => n.asset === asset).map((n) => ({ id: n.commitment.toString(), amount: n.amount })),
  };
}

/** The vault's cash-out fee now, in basis points (50 is 0.5%). */
export async function stellarCashOutFee(account: GloamStellarAccount): Promise<number> {
  return cashOutFeeBps(live(account).vault).catch((e) => { throw asStellarError(e); });
}

// ------------------------------------------------------------------ moving money

export interface StellarSent {
  /** The transaction, or null when it landed and which one isn't known. */
  txHash: string | null;
  explorer: string | null;
  /** Private moves of the account to itself that came first, joining or splitting its balance. */
  movesBefore: number;
}
export interface StellarPayment { to: string; amount: bigint }

// One move at a time: two at once would reach for the same notes.
function inTurn<T>(s: State, run: () => Promise<T>): Promise<T> {
  const next = s.queue.then(run, run);
  s.queue = next.catch(() => {});
  return next;
}

/** One proven move. `paying`: whether it is the one that pays, so a lost answer matters. */
async function send(s: State, intent: Intent, signal: AbortSignal, paying: boolean): Promise<string | null> {
  let sending = false;
  const request: Request = {
    keys: s.keys, intent, signal, relay: s.relay, progress: () => {}, pending: () => {},
    proved: () => { sending = true; },
    prove: async (job) => {
      let files = s.files.get(job.circuit);
      if (!files) {
        files = loadFiles(job.circuit, `${s.base}/circuits`);
        s.files.set(job.circuit, files);
        files.catch(() => s.files.delete(job.circuit));
      }
      return proveLocal(job, await files);
    },
  };
  try {
    return await execute(request, null);
  } catch (e) {
    throw asStellarError(e, sending && paying);
  }
}

type MoveOptions = AssetInput & { signal?: AbortSignal };

function move(account: GloamStellarAccount, make: Move, options: MoveOptions): Promise<StellarSent> {
  const s = live(account), symbol = options.asset ?? "USDC", asset = contractOf(s, symbol);
  const signal = options.signal ?? new AbortController().signal;
  return inTurn(s, async () => {
    let before = 0;
    const read = async () => (await statement(s.keys, signal)).notes;
    try {
      const notes = await read();
      if (movesBefore(notes, asset, make.amount, make.kind) === null) {
        const have = notes.filter((n) => n.asset === asset).reduce((sum, n) => sum + n.amount, 0n);
        throw new StellarError(`That is more than the private balance (${display(have)} ${symbol}). Payments still waiting must be accepted first.`, "insufficient");
      }
      const txHash = await makeMove({ symbol, asset, read, run: (intent) => send(s, intent, signal, intent.kind !== "arrange") }, make, (n) => { before = n; });
      return { txHash, explorer: txHash ? stellarExplorerTx(txHash, account.network) : null, movesBefore: before };
    } catch (e) {
      throw asStellarError(e);
    }
  });
}

function checkPayment(s: State, { to, amount }: StellarPayment, who = "`to`"): StellarPayment {
  const net = stellarNet(s.vault.network), tag = String(to).trim();
  try { recipient(tag, s.vault); } catch { throw new StellarError(`${who} is not a whole Gloam private address on ${net.label}.`, "bad_recipient"); }
  if (tag === s.keys.tag) throw new StellarError(`${who} is this account's own address.`, "bad_recipient");
  if (typeof amount !== "bigint" || amount < 1n || amount > net.maxSend) throw new StellarError(`An amount is above 0 and at most ${display(net.maxSend)}.`, "bad_amount");
  return { to: tag, amount };
}

/** Pay someone privately. They accept it on Receive; until then it can be taken back. */
export async function payStellarPrivately(account: GloamStellarAccount, input: StellarPayment & MoveOptions): Promise<StellarSent> {
  const { to, amount } = checkPayment(live(account), input);
  return move(account, { kind: "pay", amount, tag: to }, input);
}

/**
 * Pay up to 25 people in one transaction with one proof: all of them are paid or none is. The
 * explorer shows about how many, never who or how much.
 */
export async function payStellarTeam(account: GloamStellarAccount, input: { payments: readonly StellarPayment[] } & MoveOptions): Promise<StellarSent> {
  const s = live(account), { payments } = input;
  if (!payments.length || payments.length > MAX_LINES) throw new StellarError(`Pay from 1 to ${MAX_LINES} people at a time.`, "bad_input");
  if (!s.vault.payroll) throw new StellarError("This vault doesn't take payrolls.", "off");
  const people = payments.map((p, i) => checkPayment(s, p, `Payment ${i + 1}'s \`to\``)).map((p) => {
    if (p.amount > MAX_LINE_AMOUNT) throw new StellarError("One of those amounts is too large for a payroll.", "bad_amount");
    return { tag: p.to, amount: p.amount };
  });
  return move(account, { kind: "payroll", amount: people.reduce((sum, p) => sum + p.amount, 0n), people }, input);
}

/** Cash out to a public Stellar account (G...). It shows the destination and the amount. */
export async function cashOutStellar(account: GloamStellarAccount, input: StellarPayment & { maxFeeBps?: number } & MoveOptions): Promise<StellarSent & { fee: bigint }> {
  const s = live(account), net = stellarNet(s.vault.network), symbol = input.asset ?? "USDC";
  contractOf(s, symbol);
  let to: string;
  try { to = validateAddress(String(input.to).trim()); } catch (e) { throw new StellarError((e as Error).message, "bad_recipient"); }
  const { amount } = input;
  if (typeof amount !== "bigint" || amount < 1n || amount > net.maxSend) throw new StellarError(`An amount is above 0 and at most ${display(net.maxSend)}.`, "bad_amount");
  const [can, feeBps] = await Promise.all([canReceive(s.vault, symbol, to), cashOutFeeBps(s.vault)]).catch((e) => { throw asStellarError(e); });
  if (can === "needs memo") throw new StellarError("That address needs a memo with every payment, as most exchanges' do, and a cash out can't carry one. Cash out to your own wallet, then send it on.", "bad_recipient");
  if (can !== "yes") throw new StellarError(can === "not open" ? "That Stellar account isn't open yet, so it can't be paid." : `That Stellar account hasn't added ${symbol}, so it can't be paid.`, "bad_recipient");
  if (input.maxFeeBps !== undefined && feeBps > input.maxFeeBps) throw new StellarError(`The vault keeps ${feeBps / 100}% of a cash out, more than maxFeeBps allows.`, "fee_changed");
  const sent = await move(account, { kind: "cash", amount, to, feeBps }, input);
  return { ...sent, fee: cashOutFee(amount, feeBps) };
}

export interface StellarAccepted { id: string; amount: bigint; txHash: string | null; error?: StellarError }

/** Accept what waits (all of it, or the payments named by `ids`), one after the other. A failure is reported on its own row. */
export async function acceptStellarPayments(account: GloamStellarAccount, input: { ids?: readonly string[] } & MoveOptions = {}): Promise<StellarAccepted[]> {
  const s = live(account), symbol = input.asset ?? "USDC", signal = input.signal ?? new AbortController().signal;
  const { waiting } = await stellarBalance(account, { asset: symbol, signal });
  const out: StellarAccepted[] = [];
  for (const { id, amount } of waiting) {
    if (input.ids && !input.ids.includes(id)) continue;
    try {
      out.push({ id, amount, txHash: await inTurn(s, () => send(s, { kind: "secure", symbol, amount, commitment: BigInt(id) }, signal, true)) });
    } catch (e) {
      const error = asStellarError(e);
      out.push({ id, amount, txHash: null, error });
      if (error instanceof StellarOffError) break;
    }
  }
  return out;
}

/** "2.5" as base units, or null when it isn't a plain positive number with at most 7 decimals. */
export function stellarAmount(text: string): bigint | null {
  const m = /^(\d{1,12})(?:\.(\d{1,7}))?$/.exec(text.trim());
  const units = m ? BigInt(m[1]!) * 10_000_000n + BigInt((m[2] ?? "").padEnd(7, "0")) : 0n;
  return units > 0n ? units : null;
}
/** Base units as "2.5". */
export const formatStellarAmount = (units: bigint): string => display(units);
