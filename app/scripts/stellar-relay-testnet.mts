/**
 * Live, on Stellar testnet with throwaway keys made here: a private account opened from a wallet's
 * signature, and Gloam's relay sending everything it does. No existing wallet, key or money is used.
 *
 * Run from app/:  ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/stellar-relay-testnet.mts testnet
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import Module from "node:module";
import { fileURLToPath } from "node:url";
import { Keypair, Networks, Transaction, FeeBumpTransaction, TransactionBuilder } from "@stellar/stellar-sdk/base";
import { Server } from "@stellar/stellar-sdk/rpc";

const stub = fileURLToPath(new URL("./server-only-stub.cjs", import.meta.url));
const M = Module as unknown as { _resolveFilename: (req: string, ...rest: unknown[]) => string };
const resolve = M._resolveFilename;
M._resolveFilename = function (req: string, ...rest: unknown[]) {
  return req === "server-only" ? stub : resolve.call(this, req, ...rest);
};
if (process.argv[2] !== "testnet") throw Error("Say testnet: this sends real testnet transactions.");
process.env.GLOAM_PARTNERS_STORE = "memory";

const { activate, balances } = await import("../src/lib/stellarWallet");
type SignTrust = import("../src/lib/stellarWallet").SignTrust;
const { seedFromWalletSignature } = await import("../src/lib/stellarPrivate/account");
const { TEST_VAULT: vault } = await import("../src/lib/stellarPrivate/deployment");
const { execute, statement } = await import("../src/lib/stellarPrivate/flow");
type Intent = import("../src/lib/stellarPrivate/flow").Intent;
const { openAccount } = await import("../src/lib/stellarPrivate/keys");
const { encodeOp, parseOp } = await import("../src/lib/stellarPrivate/ops");
const { loadFiles, proveLocal } = await import("../src/lib/stellarPrivate/proofEngine");
const { RelayRefused } = await import("../src/lib/stellarPrivate/relayClient");
const relay = await import("../src/lib/stellarPrivate/relayServer");

const CIRCUITS = process.env.STELLAR_CIRCUITS ?? "https://www.gloam.trade/circuits";
const started = Date.now();
const say = (...a: unknown[]) => console.log(((Date.now() - started) / 1000).toFixed(0).padStart(4) + "s", ...a);
const signal = new AbortController().signal;
const server = new Server("https://soroban-testnet.stellar.org");

const main = Keypair.random(), payerWallet = Keypair.random(), outWallet = Keypair.random();
await Promise.all([main, payerWallet, outWallet].map(k => activate(k.publicKey(), signal)));
say("three throwaway accounts open");

const channels = relay.relayChannels(main, { STELLAR_RELAY_CHANNELS: "2" });
const chain = relay.relayChain(vault, main);
const finishing: Promise<void>[] = [];
const codes: string[] = [];
const relayed = { async send(v: typeof vault, op: Parameters<typeof encodeOp>[0]) {
  assert.equal(v.contract, vault.contract);
  const read = parseOp(JSON.parse(JSON.stringify(encodeOp(op))));
  assert.deepEqual(read, op, "the wire changes nothing");
  const out = await relay.relaySend({ op: read!, vault, main, channels, chain, verify: o => relay.verifyOp(o, CIRCUITS),
    screen: async () => true, count: async () => null });
  if (!out.ok) { codes.push(out.code); throw new RelayRefused(out.code + ": " + out.message); }
  finishing.push(out.finish());
  return out.hash;
} };

const files = new Map<string, ReturnType<typeof loadFiles>>();
const prove = async (job: Parameters<typeof proveLocal>[0]) => {
  if (!files.has(job.circuit)) files.set(job.circuit, loadFiles(job.circuit, CIRCUITS));
  return proveLocal(job, await files.get(job.circuit)!);
};
const sign: SignTrust = async xdr => { const tx = new Transaction(xdr, Networks.TESTNET); tx.sign(payerWallet); return tx.toXDR(); };
const person = () => {
  const signature = new Uint8Array(randomBytes(65));
  const open = () => openAccount(seedFromWalletSignature(signature, 0), vault);
  const keys = open();
  return { keys, open, run: async (intent: Intent) => {
    const at = Date.now();
    const hash = await execute({ keys, intent, prove, signal, from: payerWallet.publicKey(), relay: relayed, progress: () => {}, pending: () => {} }, sign);
    say(intent.kind, Number(intent.amount) / 1e7, "landed in", ((Date.now() - at) / 1000).toFixed(0) + "s", hash);
    return hash!;
  } };
};
const payer = person(), payee = person();
await payer.run({ kind: "shield", symbol: "XLM", amount: 10_000_000n });
await payer.run({ kind: "shield", symbol: "XLM", amount: 4_000_000n });
assert.deepEqual((await statement(payer.open())).notes.map(n => n.amount), [10_000_000n, 4_000_000n], "a fresh sign-in finds both deposits");
assert.deepEqual((await statement(payee.open())).notes, [], "and another account finds neither");

const paid = await payer.run({ kind: "send", symbol: "XLM", amount: 12_000_000n, inputs: 2, tag: payee.keys.tag });
const arrived = await statement(payee.open());
assert.deepEqual([arrived.notes.length, arrived.incoming.map(n => n.amount)], [0, [12_000_000n]]);
await payee.run({ kind: "secure", symbol: "XLM", amount: 12_000_000n, commitment: arrived.incoming[0]!.commitment });
const mine = (await statement(payee.open())).notes;
assert.deepEqual(mine.map(n => n.amount), [12_000_000n]);

// One note into two of its own, so an exact amount can be cashed out.
await payee.run({ kind: "arrange", symbol: "XLM", amount: 5_000_000n, inputs: 1 });
const split = await statement(payee.open());
assert.deepEqual(split.notes.map(n => n.amount).sort(), [5_000_000n, 7_000_000n].sort());
assert.deepEqual(split.activity.map(a => [a.label, a.amount]), [["Received", 12_000_000n]], "arranging its own notes is not a payment");

const before = await balances(outWallet.publicKey(), signal);
const note = split.notes.find(n => n.amount === 5_000_000n)!;
const cash: Intent = { kind: "cash", symbol: "XLM", amount: note.amount, commitment: note.commitment, to: outWallet.publicKey() };
const both = await Promise.allSettled([payee.run(cash), new Promise(r => setTimeout(r, 1500)).then(() => payee.run(cash))]);
// Whichever proof is ready first goes out. Under load that need not be the one that started first.
const sent = both.flatMap(r => r.status === "fulfilled" ? [r.value as string] : []);
const refused = both.flatMap(r => r.status === "rejected" ? [String((r.reason as Error)?.message ?? r.reason)] : []);
say("the same cash out twice at once:", sent.length, "sent, refused:", refused.join(" | "), "(" + codes.join(", ") + ")");
assert.equal(sent.length, 1, "the same cash out twice at once goes out once");
const after = await balances(outWallet.publicKey(), signal);
assert.equal(Number(after!.xlm) - Number(before!.xlm), 0.5, "the wallet got the whole amount and paid no network fee");

// A proof with one byte changed is refused before the relay pays for anything.
await Promise.all(finishing);
const settledBalance = await chain.balance();
const rest = (await statement(payee.open())).notes[0]!;
let captured: Parameters<typeof encodeOp>[0] | undefined;
await assert.rejects(execute({ keys: payee.keys, intent: { kind: "cash", symbol: "XLM", amount: rest.amount, commitment: rest.commitment, to: outWallet.publicKey() },
  prove, signal, relay: { async send(_v, op) { captured = op; throw new RelayRefused("held"); } }, progress: () => {}, pending: () => {} }, null), /held/);
const op = captured!;
assert.ok(op.kind === "unshield");
for (const [what, changed] of [["another recipient", { ...op, to: payerWallet.publicKey() }], ["another amount", { ...op, amount: op.amount - 1n }],
  ["a changed proof", { ...op, proof: op.proof.map((b, i) => i === 5000 ? b ^ 1 : b) }]] as const) {
  await assert.rejects(relayed.send(vault, changed), /bad_proof/, what);
}
assert.equal(await chain.balance(), settledBalance, "and paid nothing for them");

// Who the network sees: the relay's own accounts, never the person's wallet.
const own = new Set([main.publicKey(), ...channels.map(c => c.publicKey())]);
for (const hash of [paid, sent[0]!]) {
  const got = await server.getTransaction(hash);
  assert.ok(got.status === "SUCCESS");
  const tx = TransactionBuilder.fromXDR(got.envelopeXdr, Networks.TESTNET);
  assert.ok(tx instanceof FeeBumpTransaction && tx.feeSource === main.publicKey() && own.has(tx.innerTransaction.source));
  assert.ok(!got.envelopeXdr.toXDR("base64").includes(Buffer.from(payerWallet.rawPublicKey()).toString("base64").slice(4, 36)));
}
say("relay spent", ((10_000e7 - Number(settledBalance)) / 1e7).toFixed(2), "test XLM, two sending accounts included");
say("done");
