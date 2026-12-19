import {
  Account, Address, Networks, Operation, TransactionBuilder, nativeToScVal, scValToNative, xdr, type Transaction,
} from "@stellar/stellar-sdk/base";
import * as rpc from "@stellar/stellar-sdk/rpc";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { WalletError, validateAddress, verifiedSignature, type SignTrust } from "../stellarWallet";
import { TEST_VAULT, type StellarVault } from "./deployment";
import { toWord } from "./field";
import { recordBatch } from "./recordBatch";
import { rpcRead } from "./rpcRead";
import { ensureActive } from "./scanBudget";
import { selectNotes } from "./selection";
import { HistoryChanged, historyReader, type History } from "./history";
import { recipient, type Keys } from "./keys";
import { makeNote, type Note } from "./note";
import type { MerklePath } from "./tree";
import { poseidon3 } from "./poseidon";
import { confirmOnce } from "./confirmation";
import { Prover, type RunProof } from "./prover";

const server = new rpc.Server("https://soroban-testnet.stellar.org", { timeout: 30_000 });
const addr = (a: string) => Address.fromString(a).toScVal();
const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(b);
const word = (n: bigint) => bytes(toWord(n));
const units = (amount: bigint) => nativeToScVal(amount, { type: "i128" });
const cap = 100000000n;
const assetLimit = 10n * cap;
export type SymbolName = keyof typeof TEST_VAULT.assets;
export type Intent = { kind: "shield"; symbol: SymbolName; amount: bigint } |
  { kind: "send"; symbol: SymbolName; amount: bigint; tag: string; inputs: 1 | 2 } |
  { kind: "cash"; symbol: SymbolName; commitment: bigint; amount: bigint } |
  { kind: "secure"; symbol: SymbolName; commitment: bigint; amount: bigint };
export type Request = {
  keys: Keys; intent: Intent; signal: AbortSignal; prove: RunProof;
  progress: (label: string) => void;
  pending: (hash: string, stage: boolean, expiry: number) => Promise<void> | void;
};

export function parseAmount(text: string, send = false) {
  if (!/^(0|[1-9]\d{0,2})(\.\d{1,7})?$/.test(text)) throw new WalletError("Enter an amount with up to 7 decimal places.");
  const [whole, fraction = ""] = text.split(".");
  const amount = BigInt(whole!) * 10000000n + BigInt(fraction.padEnd(7, "0"));
  if (amount < 1n || amount > (send ? assetLimit : cap)) throw new WalletError(send ? "Send up to 100 test units." : "Shield up to 10 test units.");
  return amount;
}
export function display(amount: bigint) {
  const text = amount.toString().padStart(8, "0");
  return (text.slice(0, -7) + "." + text.slice(-7)).replace(/\.?0+$/, "");
}

async function simulate(source: string, method: string, args: xdr.ScVal[] = [], signal?: AbortSignal, vault: StellarVault = TEST_VAULT) {
  // History is an unsigned read. Every operation that can be submitted
  // still needs the account's real sequence number.
  const address = validateAddress(source);
  const account = method === "history" ? new Account(address, "0") : await rpcRead(() => server.getAccount(address), signal);
  const tx = new TransactionBuilder(account, { networkPassphrase: Networks.TESTNET, fee: "1000" })
    .addOperation(Operation.invokeContractFunction({ contract: vault.contract, function: method, args }))
    .setTimeout(180).build();
  const sim = await rpcRead(() => server.simulateTransaction(tx), signal);
  if (rpc.Api.isSimulationError(sim) || rpc.Api.isSimulationRestore(sim) || !sim.result)
    throw new WalletError("Stellar couldn’t simulate " + method + ". Check the account, trustline and testnet vault, then refresh.");
  return { sim, tx, value: scValToNative(sim.result.retval) };
}

const sessions = new WeakMap<Keys, ReturnType<typeof historyReader>>();
async function snapshot(keys: Keys, signal?: AbortSignal) {
  const { vault } = keys;
  ensureActive(signal);
  const [network, health] = await Promise.all([rpcRead(() => server.getNetwork(), signal), rpcRead(() => server.getHealth(), signal)]);
  if (network.passphrase !== Networks.TESTNET || health.status !== "healthy")
    throw new WalletError("Stellar testnet is unavailable.");
  if (health.latestLedger < vault.ledger) throw new WalletError("Stellar testnet was reset or is behind the vault.");
  const reader = sessions.get(keys) ?? historyReader(vault);
  sessions.set(keys, reader);
  const read = () => reader(async cursor => (await simulate(vault.owner, "history", [bytes(cursor)], signal, vault)).value, signal, keys.legacy ? undefined : recordBatch(server));
  try {
    return await read();
  } catch (err) {
    if (!(err instanceof HistoryChanged)) throw err;
    return read();
  }
}

export async function outcome(hash: string, expiry: number) {
  const tx = await server.getTransaction(hash);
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

async function submit(request: Request, sign: SignTrust, method: "shield" | "stage" | "transfer" | "unshield" | "prepare2" | "settle2", args: xdr.ScVal[]) {
  const { keys: { address }, signal, progress, pending } = request;
  ensureActive(signal);
  progress("Checking " + method + " on testnet…");
  const { sim, tx } = await simulate(address, method, args, signal, request.keys.vault);
  const assembled = rpc.assembleTransaction(tx, sim).build() as Transaction;
  // Test XLM only. Persistent payment rows include the full encrypted memo, and the current vault
  // keeps every new entry 120 days (the mainnet minimum), so a send pays about 3.3 test XLM of
  // rent at testnet's rate on 20 December 2026, a shield or cash out about 0.6.
  const feeLimit = method === "transfer" || method === "settle2" ? 60000000n
    : method === "shield" || method === "unshield" ? 15000000n : 2500000n;
  if (BigInt(assembled.fee) > feeLimit || assembled.source !== address || assembled.operations.length !== 1)
    throw new WalletError("Unexpected testnet fee (" + display(BigInt(assembled.fee)) + " XLM) or operation. Nothing signed.");
  progress("Signing " + method + "…");
  const { signed, hash } = await verifiedSignature(assembled, address, signal, sign);
  if (signed.toEnvelope().toXDR().length > 132096) throw new WalletError("Proof exceeds the testnet transaction limit.");
  ensureActive(signal);
  await pending(hash, method === "stage" || method === "prepare2", Number(signed.timeBounds?.maxTime));
  ensureActive(signal);
  progress("Waiting for " + method + " confirmation…");
  return confirmOnce(hash, method, signal, () => server.sendTransaction(signed), id => server.getTransaction(id));
}

async function stage(request: Request, sign: SignTrust, proof: Uint8Array) {
  const hash = bytes(keccak_256(proof));
  const end = Math.max(0, proof.length - 120000);
  const sender = addr(request.keys.address);
  let part = 0;
  for (let i = 0; i < end; i += 64000) {
    await submit(request, sign, "stage", [sender, hash, xdr.ScVal.scvU32(part++), bytes(proof.slice(i, Math.min(i + 64000, end)))]);
  }
  return [sender, hash, xdr.ScVal.scvU32(part), bytes(proof.slice(end))];
}

export async function execute(request: Request, sign: SignTrust) {
  const { keys, intent, progress, signal } = request;
  const { address } = keys;
  const { amount } = intent;
  if (keys.legacy && intent.kind !== "cash") throw new WalletError("Previous vault is withdrawal only.");
  const asset = keys.vault.assets[intent.symbol];
  if (!asset || typeof amount !== "bigint" || amount < 1n || amount > (intent.kind === "shield" ? cap : assetLimit)) throw new WalletError("Invalid testnet amount or asset.");
  ensureActive(signal);
  progress("Checking vault history…");
  const history = await snapshot(keys, signal);
  const prover = new Prover(request.prove);
  ensureActive(signal);
  progress("Creating and checking a proof on this device…");
  if (intent.kind === "shield") {
    const ordinal = history.events.filter(({ deposit: d }) => d?.from === address && d.asset === asset && d.amount === amount).length;
    const note = keys.deposit(asset, amount, ordinal);
    const { proof } = await prover.shield(note);
    return submit(request, sign, "shield", [addr(address), addr(asset), units(amount), word(note.commitment), bytes(proof)]);
  }
  const view = await viewFor(keys, history, signal);
  const available = view.notes.filter(n => n.asset === asset);
  // A received payment that is not yet secured can be secured, or cashed out whole (which also
  // makes it final). It is never used to pay someone else.
  const incoming = view.incoming.filter(n => n.asset === asset);
  const selected = intent.kind === "cash" || intent.kind === "secure"
    ? (intent.kind === "cash" ? [...available, ...incoming] : incoming).filter(n => n.commitment === intent.commitment && n.amount === amount)
    : selectNotes(available, asset, amount);
  if (!selected.length || selected.length !== (intent.kind === "send" ? intent.inputs : 1))
    throw new WalletError(intent.kind === "secure" ? "This payment changed. Refresh to see whether it is still open."
      : "Available notes changed. Refresh and review the payment again.");
  const inputs = selected.map(note => ({ note, path: history.tree.path(note.index!) }));
  const { note, path } = inputs[0]!;
  const root = history.tree.root();
  if (intent.kind === "cash") {
    const { value } = await simulate(address, "fee", [], signal, keys.vault);
    if (value.bps !== 0) throw new WalletError("Unexpected vault withdrawal fee.");
    const { proof } = await prover.unshield({ root, note, path, recipient: address });
    const parts = await stage(request, sign, proof);
    return submit(request, sign, "unshield", [...parts, word(root), word(note.nullifier), addr(asset), addr(address), units(note.amount)]);
  }
  if (intent.kind === "secure") return secure(request, sign, root, note, path);
  if (intent.kind !== "send") throw new WalletError("Unsupported payment.");
  recipient(intent.tag);
  if (intent.tag.trim() === keys.tag) throw new WalletError("Choose a different recipient.");
  const payment = makeNote(amount, asset);
  const secret = keys.changeKey(note.nullifier, payment.commitment);
  const remainder = selected.reduce((sum, n) => sum + n.amount, 0n) - amount;
  const change = { secret, asset, amount: remainder, commitment: poseidon3(secret, remainder, note.assetInput) };
  const memo = keys.seal(payment, intent.tag, change.commitment, remainder);
  if (inputs.length === 2) {
    const { proof, publicInputs } = await prover.transfer2(root, inputs, payment, change, memo);
    const parts = await stage(request, sign, proof);
    const statement = [...publicInputs.slice(0, 5).map(word), bytes(memo)];
    await submit(request, sign, "prepare2", [...parts, ...statement]);
    // No notes are spent by staging or preparation. Only settlement can move funds.
    return submit(request, sign, "settle2", [addr(address), ...statement]);
  }
  const { proof } = await prover.transfer({ root, input: note, path, payment, change, memo });
  const parts = await stage(request, sign, proof);
  return submit(request, sign, "transfer", [...parts, word(root), word(note.nullifier), word(payment.commitment), word(change.commitment), bytes(memo)]);
}

// Move a received payment into the note only this backup can spend (keys.secured), with zero
// change, sealed back to this backup. Its payer can take it back until this lands, so a failed
// move is settled from the vault history: secured if ours landed, taken back if the payer's did.
async function secure(request: Request, sign: SignTrust, root: bigint, note: Note, path: MerklePath) {
  const { keys, signal } = request;
  const fresh = keys.secured(note);
  const secret = keys.changeKey(note.nullifier, fresh.commitment);
  const change = { secret, asset: note.asset, amount: 0n, commitment: poseidon3(secret, 0n, note.assetInput) };
  const memo = keys.seal(fresh, keys.tag, change.commitment, 0n, note.nullifier);
  const { proof } = await new Prover(request.prove).transfer({ root, input: note, path, payment: fresh, change, memo });
  try {
    const parts = await stage(request, sign, proof);
    return await submit(request, sign, "transfer", [...parts, word(root), word(note.nullifier), word(fresh.commitment), word(change.commitment), bytes(memo)]);
  } catch (err) {
    if (signal.aborted) throw err;
    const after = await viewFor(keys, await snapshot(keys, signal), signal).catch(() => null);
    if (after?.notes.some(n => n.commitment === fresh.commitment)) return null;
    if (after && !after.incoming.some(n => n.nullifier === note.nullifier))
      throw new WalletError("The sender took this payment back before it was secured. Nothing was received.");
    throw err;
  }
}
