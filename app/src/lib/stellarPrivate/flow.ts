import {
  Address, Networks, Operation, TransactionBuilder, nativeToScVal, scValToNative, xdr, type Transaction,
} from "@stellar/stellar-sdk/base";
import * as rpc from "@stellar/stellar-sdk/rpc";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { WalletError, validateAddress, verifiedSignature, type SignTrust } from "../stellarWallet";
import { TEST_VAULT as vault } from "./deployment";
import { toWord } from "./field";
import { selectNotes } from "./selection";
import { HistoryChanged, readHistory } from "./history";
import { recipient, type Keys } from "./keys";
import { makeNote } from "./note";
import { poseidon3 } from "./poseidon";
import { Prover, type RunProof } from "./prover";

const server = new rpc.Server("https://soroban-testnet.stellar.org", { timeout: 30_000 });
const addr = (a: string) => Address.fromString(a).toScVal();
const bytes = (b: Uint8Array) => xdr.ScVal.scvBytes(b);
const word = (n: bigint) => bytes(toWord(n));
const units = (amount: bigint) => nativeToScVal(amount, { type: "i128" });
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const cap = 100000000n;
const assetLimit = 10n * cap;
export type SymbolName = keyof typeof vault.assets;
export type Intent = { kind: "shield"; symbol: SymbolName; amount: bigint } |
  { kind: "send"; symbol: SymbolName; amount: bigint; tag: string; inputs: 1 | 2 } |
  { kind: "cash"; symbol: SymbolName; commitment: bigint; amount: bigint };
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

function ensureActive(signal: AbortSignal) {
  if (signal.aborted) throw new WalletError("Wallet disconnected.");
}
async function simulate(source: string, method: string, args: xdr.ScVal[] = []) {
  const account = await server.getAccount(validateAddress(source));
  const tx = new TransactionBuilder(account, { networkPassphrase: Networks.TESTNET, fee: "1000" })
    .addOperation(Operation.invokeContractFunction({ contract: vault.contract, function: method, args }))
    .setTimeout(180).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim) || rpc.Api.isSimulationRestore(sim) || !sim.result)
    throw new WalletError("Stellar couldn’t simulate " + method + ". Check the account, trustline and testnet vault, then refresh.");
  return { sim, tx, value: scValToNative(sim.result.retval) };
}

async function snapshot(source: string) {
  const [network, health] = await Promise.all([server.getNetwork(), server.getHealth()]);
  if (network.passphrase !== Networks.TESTNET || health.status !== "healthy")
    throw new WalletError("Stellar testnet is unavailable.");
  if (health.latestLedger < vault.ledger) throw new WalletError("Stellar testnet was reset or is behind the vault.");
  const read = () => readHistory(async cursor => (await simulate(source, "history", [bytes(cursor)])).value);
  try {
    return await read();
  } catch (err) {
    if (!(err instanceof HistoryChanged)) throw err;
    return read();
  }
}

export async function outcome(hash: string, expiry: number) {
  const tx = await server.getTransaction(hash);
  if (tx.status === rpc.Api.GetTransactionStatus.SUCCESS) return "confirmed";
  if (tx.status === rpc.Api.GetTransactionStatus.FAILED) return "failed";
  if (expiry > 0 && tx.latestLedgerCloseTime > expiry && tx.oldestLedgerCloseTime < expiry - 180) return "expired";
  return "unknown";
}

export async function statement(keys: Keys) {
  return keys.replay(await snapshot(keys.address));
}

export async function scan(keys: Keys) {
  return (await statement(keys)).notes;
}

async function submit(request: Request, sign: SignTrust, method: "shield" | "stage" | "transfer" | "unshield" | "prepare2" | "settle2", args: xdr.ScVal[]) {
  const { keys: { address }, signal, progress, pending } = request;
  ensureActive(signal);
  progress("Checking " + method + " on testnet…");
  const { sim, tx } = await simulate(address, method, args);
  const assembled = rpc.assembleTransaction(tx, sim).build() as Transaction;
  // Test XLM only. Persistent payment rows include the full encrypted memo.
  const feeLimit = method === "transfer" || method === "settle2" ? 20000000n
    : method === "shield" || method === "unshield" ? 5000000n : 2500000n;
  if (BigInt(assembled.fee) > feeLimit || assembled.source !== address || assembled.operations.length !== 1)
    throw new WalletError("Unexpected testnet fee (" + display(BigInt(assembled.fee)) + " XLM) or operation. Nothing signed.");
  progress("Signing " + method + "…");
  const { signed, hash } = await verifiedSignature(assembled, address, signal, sign);
  if (signed.toEnvelope().toXDR().length > 132096) throw new WalletError("Proof exceeds the testnet transaction limit.");
  ensureActive(signal);
  await pending(hash, method === "stage" || method === "prepare2", Number(signed.timeBounds?.maxTime));
  ensureActive(signal);
  progress("Waiting for " + method + " confirmation…");
  const reply = await server.sendTransaction(signed);
  if (reply.hash !== hash || !["PENDING", "DUPLICATE"].includes(reply.status))
    throw new WalletError("Submission wasn’t confirmed. Check the transaction and refresh before retrying.");
  for (let i = 0; i < 60; i++) {
    ensureActive(signal);
    const result = await server.getTransaction(hash);
    if (result.status === rpc.Api.GetTransactionStatus.SUCCESS) return hash;
    if (result.status === rpc.Api.GetTransactionStatus.FAILED) throw new WalletError("Stellar rejected " + method + ". Refresh before trying again.");
    await sleep(1500);
  }
  throw new WalletError("Outcome unknown. Check the transaction and refresh before retrying.");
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
  const asset = vault.assets[intent.symbol];
  if (!asset || typeof amount !== "bigint" || amount < 1n || amount > (intent.kind === "shield" ? cap : assetLimit)) throw new WalletError("Invalid testnet amount or asset.");
  ensureActive(signal);
  progress("Checking vault history…");
  const history = await snapshot(address);
  const prover = new Prover(request.prove);
  ensureActive(signal);
  progress("Creating and checking a proof on this device…");
  if (intent.kind === "shield") {
    const ordinal = history.events.filter(({ deposit: d }) => d?.from === address && d.asset === asset && d.amount === amount).length;
    const note = keys.deposit(asset, amount, ordinal);
    const { proof } = await prover.shield(note);
    return submit(request, sign, "shield", [addr(address), addr(asset), units(amount), word(note.commitment), bytes(proof)]);
  }
  const available = keys.recover(history).filter(n => n.asset === asset);
  const selected = intent.kind === "cash"
    ? available.filter(n => n.commitment === intent.commitment && n.amount === amount)
    : selectNotes(available, asset, amount);
  if (!selected.length || selected.length !== (intent.kind === "cash" ? 1 : intent.inputs))
    throw new WalletError("Available notes changed. Refresh and review the payment again.");
  const inputs = selected.map(note => ({ note, path: history.tree.path(note.index!) }));
  const { note, path } = inputs[0]!;
  const root = history.tree.root();
  if (intent.kind === "cash") {
    const { value } = await simulate(address, "fee");
    if (value.bps !== 0) throw new WalletError("Unexpected vault withdrawal fee.");
    const { proof } = await prover.unshield({ root, note, path, recipient: address });
    const parts = await stage(request, sign, proof);
    return submit(request, sign, "unshield", [...parts, word(root), word(note.nullifier), addr(asset), addr(address), units(note.amount)]);
  }
  if (intent.kind !== "send") throw new WalletError("Unsupported payment.");
  recipient(intent.tag);
  if (intent.tag.trim() === keys.tag) throw new WalletError("Choose a different recipient.");
  const payment = makeNote(amount, asset);
  const secret = keys.changeKey(note.nullifier, payment.commitment);
  const remainder = selected.reduce((sum, n) => sum + n.amount, 0n) - amount;
  const change = { secret, asset, amount: remainder, commitment: poseidon3(secret, remainder, note.assetInput) };
  const memo = keys.seal(payment, intent.tag, change.commitment, remainder);
  if (inputs.length === 2) {
    const { proof, publicInputs } = await prover.transfer2(root, inputs, payment, change);
    const parts = await stage(request, sign, proof);
    const statement = [...publicInputs.map(word), bytes(memo)];
    await submit(request, sign, "prepare2", [...parts, ...statement]);
    // No notes are spent by staging or preparation. Only settlement can move funds.
    return submit(request, sign, "settle2", [addr(address), ...statement]);
  }
  const { proof } = await prover.transfer({ root, input: note, path, payment, change });
  const parts = await stage(request, sign, proof);
  return submit(request, sign, "transfer", [...parts, word(root), word(note.nullifier), word(payment.commitment), word(change.commitment), bytes(memo)]);
}
