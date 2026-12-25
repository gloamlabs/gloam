// Copied from app/src/lib/stellarPrivate/flow.ts by scripts/vendor-stellar.mjs. Edit it there.
import {
  Account, Address, Asset, Keypair, Operation, StrKey, TransactionBuilder, nativeToScVal, scValToNative, xdr, type Transaction,
} from "@stellar/stellar-sdk/base";
import * as rpc from "@stellar/stellar-sdk/rpc";
import { stellarNet, stellarRpc, type StellarNetwork } from "./stellarNet.js";
import { WalletError, validateAddress, verifiedSignature, type SignTrust } from "./stellarWallet.js";
import { TEST_VAULT, type StellarSymbol, type StellarVault } from "./deployment.js";
import { randomSecret, toWord } from "./field.js";
import { recordBatch } from "./recordBatch.js";
import { rpcRead } from "./rpcRead.js";
import { ensureActive } from "./scanBudget.js";
import { selectNotes } from "./selection.js";
import { HistoryChanged, historyReader, type History } from "./history.js";
import { recipient, type Keys } from "./keys.js";
import { makeNote } from "./note.js";
import { MAX_LINES, MAX_LINE_AMOUNT } from "./payrollMessage.js";
import { feeKind, outputs, vaultCalls, type VaultMethod, type VaultOp } from "./ops.js";
import { poseidon3 } from "./poseidon.js";
import { balanceKey, readBalance } from "./tokenBalance.js";
import { ChainRejected, confirmOnce } from "./confirmation.js";
import { Prover, type Output, type RunProof } from "./prover.js";
import { RelayRefused, type StellarRelay } from "./relayClient.js";

const servers = new Map<StellarNetwork, rpc.Server>();
function serverFor(network: StellarNetwork): rpc.Server {
  const have = servers.get(network);
  if (have) return have;
  const { url, allowHttp } = stellarRpc(network);
  const server = new rpc.Server(url, { timeout: 30_000, allowHttp });
  servers.set(network, server);
  return server;
}
const addr = (a: string) => Address.fromString(a).toScVal();
const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(b);
const word = (n: bigint) => bytes(toWord(n));
const units = (amount: bigint) => nativeToScVal(amount, { type: "i128" });
/** The most the vault's cash-out fee can ever be (gloam-vault MAX_WITHDRAW_FEE_BPS). */
const MAX_FEE_BPS = 100;
export type SymbolName = StellarSymbol;
export type Intent = { kind: "shield"; symbol: SymbolName; amount: bigint } |
  { kind: "send"; symbol: SymbolName; amount: bigint; tag: string; inputs: 1 | 2 } |
  /** `to`: who is paid (the backup's own account when left out). `feeBps`: the vault fee the person was shown. */
  { kind: "cash"; symbol: SymbolName; commitment: bigint; amount: bigint; to?: string; feeBps?: number;
    /** The account is a claim link's (claim.ts), whose payment goes straight out: it has nothing else to spend. */
    fromLink?: boolean;
    /** `to` is the contract that takes it to another network (cctpOut.ts). */
    exit?: true } |
  { kind: "secure"; symbol: SymbolName; commitment: bigint; amount: bigint } |
  /** A payment `link` holds, a claim link's one-time account (claim.ts), into a note only this account can make. */
  { kind: "claim"; symbol: SymbolName; commitment: bigint; amount: bigint; link: Keys } |
  /** Two of this account's notes into one of its own, or one into `amount` and the rest: what a payment or a
   *  cash out needs first when no note fits. Nobody is paid. */
  { kind: "arrange"; symbol: SymbolName; amount: bigint; inputs: 1 | 2 } |
  /** Up to 25 people from one note, all paid by the same transaction or none of them. `amount`: their total. */
  { kind: "payroll"; symbol: SymbolName; amount: bigint; people: readonly { tag: string; amount: bigint }[] };
/** A hint for loading pinned public files while checking history. The actual proof job always selects its own circuit. */
export function circuitForIntent(intent: Intent) {
  switch (intent.kind) {
    case "shield": return "shield";
    case "cash": return "unshield";
    case "payroll": return "payroll";
    case "send": case "arrange": return intent.inputs === 2 ? "transfer2" : "transfer";
    default: return "transfer";
  }
}
export type Request = {
  keys: Keys; intent: Intent; signal: AbortSignal; prove: RunProof;
  /** The public wallet a private account (keys.address null) is adding from. */
  from?: string;
  /** Gloam's relay. A private account's payments, moves and cash outs always go through it. */
  relay?: StellarRelay;
  progress: (label: string) => void;
  pending: (hash: string, stage: boolean, expiry: number) => Promise<void> | void;
  /** A private account's move is proven and about to go to the relay. If this throws, it isn't sent. */
  proved?: (move: Proven) => Promise<void> | void;
};
/** What names a proven move in the vault's history: its new note, a payroll's first (none for a cash out), and the notes it spends. */
export type Proven = { payment: bigint | null; nullifiers: readonly bigint[] };

export function parseAmount(text: string, send = false, network: StellarNetwork = "testnet") {
  if (!/^(0|[1-9]\d{0,11})(\.\d{1,7})?$/.test(text)) throw new WalletError("Enter an amount with up to 7 decimal places.");
  const [whole, fraction = ""] = text.split(".");
  const amount = BigInt(whole!) * 10000000n + BigInt(fraction.padEnd(7, "0"));
  const { maxDeposit, maxSend } = stellarNet(network);
  const most = send ? maxSend : maxDeposit;
  if (amount < 1n) throw new WalletError("Enter an amount above 0.");
  if (amount > most) throw new WalletError((send ? "Send up to " : "Shield up to ") + display(most) + (network === "testnet" ? " test units." : "."));
  return amount;
}
export function display(amount: bigint) {
  const text = amount.toString().padStart(8, "0");
  return (text.slice(0, -7) + "." + text.slice(-7)).replace(/\.?0+$/, "");
}

/** What a wallet's own transaction bids to be included, in stroops: 0.01 XLM at most. Stellar charges the least that got in, 100 on a quiet day. */
const BID = "100000";

async function simulate(source: string, method: string, args: xdr.ScVal[] = [], signal?: AbortSignal, vault: StellarVault = TEST_VAULT, reading = false) {
  // A read is never signed. Every operation that can be submitted
  // still needs the account's real sequence number.
  const address = validateAddress(source);
  const net = stellarNet(vault.network);
  const server = serverFor(vault.network);
  const account = reading ? new Account(address, "0") : await rpcRead(() => server.getAccount(address), signal);
  const tx = new TransactionBuilder(account, { networkPassphrase: net.passphrase, fee: BID })
    .addOperation(Operation.invokeContractFunction({ contract: vault.contract, function: method, args }))
    .setTimeout(180).build();
  const sim = await rpcRead(() => server.simulateTransaction(tx), signal);
  if (rpc.Api.isSimulationError(sim) || rpc.Api.isSimulationRestore(sim) || !sim.result)
    throw new WalletError("Stellar couldn’t simulate " + method + ". Check the account, trustline and " + net.label + " vault, then refresh.");
  return { sim, tx, value: scValToNative(sim.result.retval) };
}

async function readVault(vault: StellarVault, method: string, args: xdr.ScVal[], signal?: AbortSignal) {
  return (await simulate(vault.owner, method, args, signal, vault, true)).value;
}

/** What one deposit of `symbol` may be right now: the vault's limit for one, or the room left in its total. */
export async function depositLimit(vault: StellarVault, symbol: SymbolName, signal?: AbortSignal): Promise<bigint> {
  const asset = vault.assets[symbol];
  if (!asset) return 0n;
  const s = await readVault(vault, "asset", [addr(asset)], signal);
  if (![s?.per_deposit, s?.total, s?.deposited].every(v => typeof v === "bigint" && v >= 0n))
    throw new WalletError("Couldn’t read the vault’s deposit limit. Try again.");
  const room = s.total > s.deposited ? s.total - s.deposited : 0n;
  const most = s.per_deposit < room ? s.per_deposit : room;
  const { maxDeposit } = stellarNet(vault.network);
  return most < maxDeposit ? most : maxDeposit;
}

/** The vault's cash-out fee, in basis points. */
export async function cashOutFeeBps(vault: StellarVault, signal?: AbortSignal): Promise<number> {
  const { bps } = await readVault(vault, "fee", [], signal);
  if (!Number.isInteger(bps) || bps < 0 || bps > MAX_FEE_BPS) throw new WalletError("Unexpected vault cash-out fee.");
  return bps;
}
/** What the vault keeps of a cash out of `amount` (rounded down, as it does). */
export const cashOutFee = (amount: bigint, bps: number) => amount * BigInt(bps) / 10000n;

/** The entry an account sets to say every payment to it needs a memo (SEP-29): most exchanges' do. */
const MEMO_REQUIRED = "config.memo_required";
export const memoRequiredKey = (address: string) =>
  xdr.LedgerKey.data(new xdr.LedgerKeyData({ accountId: Keypair.fromPublicKey(address).xdrAccountId(), dataName: MEMO_REQUIRED }));

/**
 * Whether `to` can be paid `symbol` now. An account must be open, and to hold USDC it must have
 * added it. One that needs a memo can't be: the vault sends none, and its owner couldn't tell whose
 * money came in.
 */
export async function canReceive(vault: StellarVault, symbol: SymbolName, to: string): Promise<"yes" | "not open" | "not added" | "needs memo"> {
  const address = validateAddress(to);
  const net = stellarNet(vault.network);
  const server = serverFor(vault.network);
  const found = (read: Promise<unknown>) => read.then(() => true, (e: unknown) => {
    if (e instanceof Error && /not found/i.test(e.message)) return false;
    throw e;
  });
  // The SDK says "not found" when the node didn't answer too, so only trust it from a node that does.
  await rpcRead(() => server.getHealth());
  if (!(await found(server.getAccountEntry(address)))) return "not open";
  if (symbol === "USDC" && !(await found(server.getTrustline(address, new Asset("USDC", net.usdcIssuer))))) return "not added";
  if ((await rpcRead(() => server.getLedgerEntries(memoRequiredKey(address)))).entries.length) return "needs memo";
  return "yes";
}

const sessions = new WeakMap<object, ReturnType<typeof historyReader>>();
async function snapshot(keys: Pick<Keys, "vault" | "legacy">, signal?: AbortSignal) {
  const { vault } = keys;
  ensureActive(signal);
  const net = stellarNet(vault.network);
  const server = serverFor(vault.network);
  const [network, health] = await Promise.all([rpcRead(() => server.getNetwork(), signal), rpcRead(() => server.getHealth(), signal)]);
  if (network.passphrase !== net.passphrase || health.status !== "healthy")
    throw new WalletError(net.label + " is unavailable.");
  if (health.latestLedger < vault.ledger) throw new WalletError(net.label + " was reset or is behind the vault.");
  const reader = sessions.get(keys) ?? historyReader(vault);
  sessions.set(keys, reader);
  const read = () => reader(cursor => readVault(vault, "history", [bytes(cursor)], signal), signal, keys.legacy ? undefined : recordBatch(server, undefined, vault));
  for (let attempt = 1; ; attempt++) {
    try {
      return await read();
    } catch (err) {
      if (!(err instanceof HistoryChanged) || attempt === 3) throw err;
      await new Promise(resolve => setTimeout(resolve, 2000 * attempt)); // a ledger is about 5 seconds
    }
  }
}

export async function outcome(hash: string, expiry: number, network: StellarNetwork = "testnet") {
  const tx = await serverFor(network).getTransaction(hash);
  if (tx.txHash !== hash) throw new WalletError("Unexpected Stellar receipt. Refresh before retrying.");
  if (tx.status === rpc.Api.GetTransactionStatus.SUCCESS) return "confirmed";
  if (tx.status === rpc.Api.GetTransactionStatus.FAILED) return "failed";
  if (expiry > 0 && tx.latestLedgerCloseTime > expiry && tx.oldestLedgerCloseTime < expiry - 180) return "expired";
  return "unknown";
}

const statements = new WeakMap<Keys, { history: History; view: ReturnType<Keys["replay"]> }>();
async function viewFor(keys: Keys, history: History, signal?: AbortSignal) {
  ensureActive(signal);
  const cached = statements.get(keys);
  const view = cached?.history === history ? cached.view : await keys.replayAsync(history, signal);
  statements.set(keys, { history, view });
  return view;
}
export async function statement(keys: Keys, signal?: AbortSignal) {
  const view = await viewFor(keys, await snapshot(keys, signal), signal);
  return { notes: view.notes.map(n => ({ ...n })), incoming: view.incoming.map(n => ({ ...n })), activity: view.activity.map(e => ({ ...e })) };
}

export async function scan(keys: Keys) {
  return (await statement(keys)).notes;
}

async function submit(request: Request, sign: SignTrust, address: string, method: "shield" | VaultMethod, args: xdr.ScVal[]) {
  const { keys: { vault }, signal, progress, pending } = request;
  const net = stellarNet(vault.network);
  const server = serverFor(vault.network);
  ensureActive(signal);
  progress("Checking " + method + " on " + net.label + "…");
  const { sim, tx } = await simulate(address, method, args, signal, vault);
  const assembled = rpc.assembleTransaction(tx, sim).build() as Transaction;
  if (BigInt(assembled.fee) > net.maxFee[feeKind(method)] || assembled.source !== address || assembled.operations.length !== 1)
    throw new WalletError("Unexpected network fee (" + display(BigInt(assembled.fee)) + " XLM) or operation. Nothing signed.");
  progress("Signing " + method + "…");
  const { signed, hash } = await verifiedSignature(assembled, address, signal, sign);
  if (signed.toEnvelope().toXDR().length > 132096) throw new WalletError("Proof exceeds the network’s transaction limit.");
  ensureActive(signal);
  await pending(hash, method === "stage" || method === "prepare2", Number(signed.timeBounds?.maxTime));
  ensureActive(signal);
  progress("Waiting for " + method + " confirmation…");
  return confirmOnce(hash, method, signal, () => server.sendTransaction(signed), id => server.getTransaction(id));
}

function exitContract(to: string | undefined): string {
  if (!to || !StrKey.isValidContract(to)) throw new WalletError("That isn’t where a cash out to another network goes. Nothing was sent.");
  return to;
}

type Prove<T extends VaultOp> = Omit<T, "proof">;

// Send a proven move: through Gloam's relay for a private account, or signed step by step by the
// public account an older backup is bound to. Returns the transaction that moved the money.
async function send(request: Request, sign: SignTrust | null, op: VaultOp): Promise<string> {
  const { keys, signal, progress, relay } = request;
  if (keys.address === null) {
    if (!relay) throw new WalletError("Gloam’s relay isn’t available on " + stellarNet(keys.vault.network).label + ".");
    ensureActive(signal);
    progress("Sending privately…");
    const hash = await relay.send(keys.vault, op, signal);
    await request.pending(hash, false, 0);
    progress("Waiting for confirmation…");
    const server = serverFor(keys.vault.network);
    // The relay has sent it: there is nothing to submit again, only this hash to follow.
    return confirmOnce(hash, op.kind, signal, async () => ({ hash, status: "PENDING" }), id => server.getTransaction(id));
  }
  if (!sign) throw new WalletError("Reconnect your wallet.");
  let last = "";
  for (const call of vaultCalls(op, keys.address)) last = await submit(request, sign, keys.address, call.method, call.args);
  return last;
}

export async function execute(request: Request, sign: SignTrust | null) {
  const { keys, intent, progress, signal } = request;
  const { vault } = keys;
  const { amount } = intent;
  const net = stellarNet(vault.network);
  if (keys.legacy && intent.kind !== "cash") throw new WalletError("Previous vault is withdrawal only.");
  const asset = vault.assets[intent.symbol];
  const most = intent.kind === "shield" ? net.maxDeposit : intent.kind === "payroll" ? net.maxSend * BigInt(MAX_LINES) : net.maxSend;
  if (!asset || typeof amount !== "bigint" || amount < 1n || amount > most) throw new WalletError("Invalid " + net.label + " amount or asset.");
  const own = keys.address === null;
  // Who a cash out pays. The proof names them, so nothing after it can change who.
  const to = intent.kind !== "cash" ? null : intent.exit ? exitContract(intent.to) : validateAddress(intent.to?.trim() ?? keys.address ?? "");
  if (to && !own && to !== keys.address) throw new WalletError("Cash out to your connected account.");
  ensureActive(signal);
  progress("Checking vault history…");
  const history = await snapshot(keys, signal);
  const prover = new Prover(request.prove);
  ensureActive(signal);
  if (intent.kind === "shield") {
    const from = validateAddress(request.from ?? keys.address ?? "");
    if ((!own && from !== keys.address) || !sign) throw new WalletError("Reconnect your wallet.");
    if (amount > await depositLimit(vault, intent.symbol, signal)) throw new WalletError("That’s more than the vault takes in one deposit right now.");
    progress("Creating and checking a proof on this device…");
    const ordinal = history.events.filter(({ deposit: d }) => d?.from === from && d.asset === asset && d.amount === amount).length;
    const note = keys.deposit(asset, amount, ordinal, from);
    const { proof } = await prover.shield(note);
    return submit(request, sign, from, "shield", [addr(from), addr(asset), units(amount), word(note.commitment), bytes(proof)]);
  }
  progress("Creating and checking a proof on this device…");
  const claiming = intent.kind === "claim";
  const view = await viewFor(claiming ? intent.link : keys, history, signal);
  const available = view.notes.filter(n => n.asset === asset);
  // A received payment that is not yet secured can be secured, or cashed out whole to the
  // backup's own account (which also makes it final). It is never used to pay someone else, and
  // a private account always secures it first: a cash out to any address can't show whose it was.
  const incoming = view.incoming.filter(n => n.asset === asset);
  const selected = intent.kind === "cash" || intent.kind === "secure" || claiming
    ? (intent.kind === "secure" ? incoming : own && !claiming && !(intent.kind === "cash" && intent.fromLink) ? available : [...available, ...incoming]).filter(n => n.commitment === intent.commitment && n.amount === amount)
    : selectNotes(available, asset, amount);
  if (!selected.length || selected.length !== (intent.kind === "send" || intent.kind === "arrange" ? intent.inputs : 1))
    throw new WalletError(intent.kind === "secure" ? "This payment changed. Refresh to see whether it is still open."
      : claiming ? LINK_USED
      : "Available notes changed. Refresh and review the payment again.");
  const inputs = selected.map(note => ({ note, path: history.tree.path(note.index!) }));
  const { note, path } = inputs[0]!;
  const root = history.tree.root();
  if (intent.kind === "payroll") {
    const { people } = intent;
    if (!own || !vault.payroll) throw new WalletError("This vault doesn’t take payrolls.");
    if (!people.length || people.length > MAX_LINES || people.reduce((sum, p) => sum + p.amount, 0n) !== amount ||
      people.some(p => p.tag.trim() === keys.tag || p.amount < 1n || p.amount > net.maxSend || p.amount > MAX_LINE_AMOUNT))
      throw new WalletError("Check who is paid and how much, then try again.");
    const paid = (tag: string, value: bigint): { to: string; note: Output } => {
      const secret = randomSecret();
      return { to: tag, note: { asset, amount: value, secret, commitment: poseidon3(secret, value, note.assetInput) } };
    };
    // The vault shows how many payments a payroll made, so it is rounded up to the next 5 with
    // payments of nothing to this account, and their order says nothing about the list.
    const payments = shuffled([
      ...people.map(p => paid(p.tag.trim(), p.amount)),
      ...Array.from({ length: payrollSize(people.length) - people.length }, () => paid(keys.tag, 0n)),
    ]);
    const secret = keys.changeKey(note.nullifier, payments[0]!.note.commitment);
    const remainder = note.amount - amount;
    const change: Output = { secret, asset, amount: remainder, commitment: poseidon3(secret, remainder, note.assetInput) };
    const memo = keys.sealMany(payments, change.commitment, remainder);
    const { proof } = await prover.payroll({ memo, root, input: note, path, payments: payments.map(p => p.note), change });
    return settled(request, sign, { kind: "payroll", proof, root, nullifiers: [note.nullifier], payments: payments.map(p => p.note.commitment), change: change.commitment, memo });
  }
  if (intent.kind === "cash") {
    // Never take more than the person was shown.
    if (await cashOutFeeBps(vault, signal) > (intent.feeBps ?? 0)) throw new WalletError("The vault’s cash-out fee changed. Review the cash out again.");
    const { proof } = await prover.unshield({ root, note, path, recipient: to! });
    return settled(request, sign, { kind: "unshield", proof, root, nullifiers: [note.nullifier], asset, to: to!, amount: note.amount });
  }
  // A received payment moves into the note only this backup can spend (keys.secured), with zero
  // change, sealed back to this backup. Its payer can take it back until this lands.
  // A claim is the same move, for a payment made to a link's account instead of this one.
  const securing = intent.kind === "secure" || claiming;
  const tag = intent.kind === "send" ? intent.tag.trim() : keys.tag;
  if (intent.kind === "send") {
    recipient(tag, vault);
    if (tag === keys.tag) throw new WalletError("Choose a different recipient.");
  }
  const payment = securing ? keys.secured(note) : makeNote(amount, asset);
  const secret = keys.changeKey(note.nullifier, payment.commitment);
  const remainder = selected.reduce((sum, n) => sum + n.amount, 0n) - amount;
  const change = { secret, asset, amount: remainder, commitment: poseidon3(secret, remainder, note.assetInput) };
  const memo = keys.seal(payment, tag, change.commitment, remainder, securing ? note.nullifier : undefined);
  const rest = { root, payment: payment.commitment, change: change.commitment, memo };
  if (inputs.length === 2) {
    const two: Prove<Extract<VaultOp, { kind: "transfer2" }>> = { kind: "transfer2", ...rest, nullifiers: [note.nullifier, inputs[1]!.note.nullifier] };
    const { proof } = await prover.transfer2(root, inputs, payment, change, memo);
    return settled(request, sign, { ...two, proof });
  }
  const { proof } = await prover.transfer({ root, input: note, path, payment, change, memo });
  return settled(request, sign, { kind: "transfer", ...rest, nullifiers: [note.nullifier], proof }, securing ? { gone: claiming ? LINK_USED : TAKEN_BACK } : undefined);
}

/** The vault's whole history, as `keys` reads it: what a claim link's account is read from (claim.ts). */
export const vaultHistory = (keys: Keys, signal?: AbortSignal): Promise<History> => snapshot(keys, signal);

/** The same for someone with no account open: whoever checks a proof (lib/proofs/stellarProof). */
export const publicHistory = (vault: StellarVault, signal?: AbortSignal): Promise<History> => snapshot({ vault, legacy: false }, signal);
/** What a proof is made from (holderProof.ts): the history, and every note `keys` ever held in it. */
export async function proofSource(keys: Keys, signal?: AbortSignal) {
  const history = await snapshot(keys, signal);
  const { notes, all } = await viewFor(keys, history, signal);
  return { history, notes, all };
}

/** How many payments a payroll for `people` makes. */
export const payrollSize = (people: number) => Math.min(MAX_LINES, Math.ceil(people / 5) * 5);

function shuffled<T>(items: T[]): T[] {
  for (let i = items.length - 1; i > 0; i--) {
    const j = Number(randomSecret() % BigInt(i + 1));
    [items[i], items[j]] = [items[j]!, items[i]!];
  }
  return items;
}

/**
 * What became of a payment proven earlier, by the vault's own history: it landed, it never can
 * (its notes went elsewhere), or it is still open. Payroll asks before it pays that person again.
 */
export async function fate(keys: Keys, move: { payment: bigint; nullifiers: readonly bigint[] }, signal?: AbortSignal): Promise<"landed" | "never" | "open"> {
  return fateIn(await snapshot(keys, signal), move);
}

/**
 * `fate`, read from a history. Landed is this payment made by these notes: its first note alone
 * isn't enough, because a payment that failed on the network is public, and whoever it paid could
 * put the same note in with their own money and have it count as paid.
 */
export function fateIn(history: Pick<History, "events" | "spent">, move: { payment: bigint; nullifiers: readonly bigint[] }): "landed" | "never" | "open" {
  if (history.events.some(e => e.leaves[0] === move.payment && move.nullifiers.every(n => e.nullifiers.includes(n)))) return "landed";
  return move.nullifiers.some(n => history.spent.has(n)) ? "never" : "open";
}

/** A cash out of this account's that paid a contract: one on its way to another network (cctpOut.ts). */
export type ExitRow = { ledger: number; nullifier: bigint; exit: string; /** What it was paid, after the vault's fee. */ net: bigint };

/** This account's cash outs to other networks, newest first, from the vault's own history. */
export async function exitRows(keys: Keys, symbol: SymbolName, signal?: AbortSignal): Promise<ExitRow[]> {
  const history = await snapshot(keys, signal);
  const { activity } = await viewFor(keys, history, signal);
  const asset = keys.vault.assets[symbol];
  // The activity says which cash outs are this account's by ledger and amount. Another account's of the same
  // amount in the same ledger passes too, and is dropped later: this account's salt doesn't make its address.
  const mine = new Set(activity.filter(a => a.label === "Cashed out" && a.asset === asset).map(a => a.ledger + "/" + a.amount));
  return history.withdrawals
    .filter(w => w.asset === asset && StrKey.isValidContract(w.to) && mine.has(w.ledger + "/" + (w.amount - w.fee)))
    .map(w => ({ ledger: w.ledger, nullifier: w.nullifier, exit: w.to, net: w.amount - w.fee })).reverse();
}

/** What each contract holds of `symbol`, in one read. One that holds none, or never did, is left out. */
export async function contractBalances(vault: StellarVault, symbol: SymbolName, holders: readonly string[], signal?: AbortSignal): Promise<Map<string, bigint>> {
  const asset = vault.assets[symbol];
  if (!asset || !holders.length) return new Map();
  const { entries } = await rpcRead(() => serverFor(vault.network).getLedgerEntries(...holders.slice(0, 200).map(h => balanceKey(asset, h))), signal);
  return new Map(entries.flatMap(e => {
    const b = readBalance(e.val);
    return b && b.amount > 0n ? [[b.holder, b.amount] as const] : [];
  }));
}

const TAKEN_BACK = "The sender took this payment back before it was secured. Nothing was received.";
const LINK_USED = "This link was used before yours got there. Nothing was moved.";

/** Refusals the vault's history is asked about before they are believed (relayServer.ts, relayPolicy.ts). */
const DOUBTED = new Set(["relay_failed", "already_spent"]);

/** How long a move whose answer was lost is looked for in the vault's history. */
const LOOK_MS = 90_000;

// A private account's payment is written down before it goes (request.proved), then sent and followed.
async function settled(request: Request, sign: SignTrust | null, op: VaultOp, securing?: { gone: string }): Promise<string | null> {
  const { keys, signal, progress } = request;
  const own = keys.address === null;
  if (own) await request.proved?.({ payment: outputs(op)[0] ?? null, nullifiers: op.nullifiers });
  return landing(op, { own, securing, signal, progress, send: () => send(request, sign, op), history: () => snapshot(keys, signal) });
}

/**
 * Send `op` and say what became of it. A move whose answer was lost, or that failed, may still have
 * landed: the vault's history says. Its notes are spent and its own outputs are there: it landed
 * (null when its transaction isn't known). Spent by something else: it can never land. Still
 * unspent at the end: say what happened. Checked by scripts/selftest-stellar-claim-links.mts.
 */
export async function landing(op: VaultOp, o: {
  send(): Promise<string>;
  history(): Promise<Pick<History, "spent" | "withdrawals" | "events">>;
  /** Sent by the relay for a private account, not by an older backup's own public one. */
  own: boolean;
  /** A received payment being secured, or a link claimed: what to say when its payer or someone else was faster. */
  securing?: { gone: string };
  signal: AbortSignal;
  progress(label: string): void;
  wait?(ms: number): Promise<void>;
}): Promise<string | null> {
  const { own, securing, signal } = o;
  try {
    return await o.send();
  } catch (err) {
    // Refused before it went out, or an older backup's own signed payment: as it was. The relay's
    // word that it couldn't send, or that the money has moved, is checked in the vault first:
    // called unsent when it landed, a payment would be made twice.
    const doubted = err instanceof RelayRefused && DOUBTED.has(err.code);
    if (signal.aborted || (err instanceof RelayRefused && !doubted) || (!own && !securing)) throw err;
    const look = own && !(err instanceof ChainRejected) && !doubted;
    if (look) o.progress("Checking whether it went through…");
    for (const until = Date.now() + (look ? LOOK_MS : 0); ;) {
      const history = await o.history().catch(() => null);
      if (history && op.nullifiers.some(n => history.spent.has(n))) {
        const ours = op.kind === "unshield"
          ? history.withdrawals.some(w => w.nullifier === op.nullifiers[0] && w.to === op.to)
          : history.events.some(e => e.leaves[0] === outputs(op)[0] && e.leaves.at(-1) === op.change && op.nullifiers.every(n => e.nullifiers.includes(n)));
        if (ours) return null;
        if (securing) throw new ChainRejected(securing.gone);
        throw new ChainRejected("That money was already moved, on another device or in another tab. Nothing was sent now. Refresh to see it.");
      }
      if (Date.now() >= until || signal.aborted) throw err;
      await (o.wait?.(5000) ?? new Promise(resolve => setTimeout(resolve, 5000)));
    }
  }
}
