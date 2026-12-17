// Run explicitly with npx tsx scripts/stellar-testnet.mts testnet XLM (or USDC).
// Ephemeral testnet accounts only. No wallet credentials, recovery codes or witness data logged.
import assert from "node:assert/strict";
import { Keypair, Asset, Networks, Operation, Transaction, TransactionBuilder, Address, scValToNative } from "@stellar/stellar-sdk/base";
import { Server } from "@stellar/stellar-sdk/rpc";
import { activate, ISSUER, enableUsdc, type SignTrust } from "../src/lib/stellarWallet";
import { execute, scan, statement, type Intent } from "../src/lib/stellarPrivate/flow";
import { rpcRead } from "../src/lib/stellarPrivate/rpcRead";
import { newBackup, openKeys } from "../src/lib/stellarPrivate/keys";
import { loadFiles, proveLocal } from "../src/lib/stellarPrivate/proofEngine";
import { TEST_VAULT } from "../src/lib/stellarPrivate/deployment";
import type { Job } from "../src/lib/stellarPrivate/prover";

const symbol = process.argv[3];
const pair = process.argv[4] === "pair";
if (process.argv[2] !== "testnet" || (symbol !== "XLM" && symbol !== "USDC")) throw Error("Explicit testnet and XLM or USDC required.");
const server = new Server("https://soroban-testnet.stellar.org");
assert.equal((await server.getNetwork()).passphrase, Networks.TESTNET);
const signal = new AbortController().signal;
const prove = async (job: Job) => proveLocal(job, await loadFiles(job.circuit, process.env.STELLAR_CIRCUITS ?? "https://www.gloam.trade/circuits"));

async function participant() {
  const key = Keypair.random();
  const address = key.publicKey();
  await activate(address, signal);
  const code = newBackup(address);
  const sign: SignTrust = async (xdr, hash) => {
    const tx = new Transaction(xdr, Networks.TESTNET);
    assert.equal(Buffer.from(tx.hash()).toString("hex"), hash);
    tx.sign(key);
    return tx.toXDR();
  };
  if (symbol === "USDC") await enableUsdc(address, signal, sign);
  const restore = () => openKeys(address, code);
  const keys = restore();
  return { address, key, keys, restore,
    run: async (intent: Intent) => {
      const hash = await execute({ keys, intent, prove, signal, progress: console.log,
        pending: (h, stage) => { console.log(stage ? "stage" : intent.kind, h); } }, sign);
      assert.ok(hash, "confirmed by its own transaction");
      const tx = await rpcRead(() => server.getTransaction(hash), signal);
      assert.equal(tx.status, "SUCCESS");
      return tx;
    },
  };
}
const payer = await participant(), payee = await participant();
if (symbol === "USDC") {
  const tx = new TransactionBuilder(await rpcRead(() => server.getAccount(payer.address), signal), { fee: "1000", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.pathPaymentStrictReceive({sendAsset: Asset.native(), sendMax: "10", destination: payer.address,
      destAsset: new Asset("USDC", ISSUER), destAmount: "1", path: []})).setTimeout(120).build();
  tx.sign(payer.key);
  const sent = await server.sendTransaction(tx);
  assert.equal(sent.status, "PENDING");
  assert.equal((await server.pollTransaction(sent.hash)).status, "SUCCESS");
}

async function balance(address: string) {
  const tx = new TransactionBuilder(await rpcRead(() => server.getAccount(payer.address), signal), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({contract: TEST_VAULT.assets[symbol as "XLM" | "USDC"], function: "balance",
      args: [Address.fromString(address).toScVal()]})).setTimeout(60).build();
  const sim = await rpcRead(() => server.simulateTransaction(tx), signal);
  if (!("result" in sim) || !sim.result) throw Error("Balance unavailable");
  return BigInt(scValToNative(sim.result.retval));
}
const start = await balance(TEST_VAULT.contract);
const deposits = pair ? [4000000n, 6000000n] : [10000000n];
for (const amount of deposits) await payer.run({ kind: "shield", amount, symbol });
assert.equal(await balance(TEST_VAULT.contract), start + 10000000n);
const funded = await scan(payer.keys);
assert.deepEqual(funded.map(n => n.amount), deposits);
assert.deepEqual(await scan(payer.restore()), funded);
await payer.run({ kind: "send", inputs: pair ? 2 : 1, amount: pair ? 7000000n : 6000000n, symbol, tag: payee.restore().tag });
// A received payment is not balance until secured: its payer still knows the note's secret.
const paidAmount = pair ? 7000000n : 6000000n;
const arrived = await statement(payee.keys);
assert.deepEqual([arrived.notes, arrived.incoming.map(n => n.amount)], [[], [paidAmount]]);
assert.deepEqual(arrived.activity.map(r => [r.label, r.status]), [["Received", "open"]]);
await payee.run({ kind: "secure", amount: paidAmount, symbol, commitment: arrived.incoming[0]!.commitment });
const secured = await statement(payee.restore());
assert.deepEqual([secured.notes.map(n => n.amount), secured.incoming], [[paidAmount], []]);
assert.notEqual(secured.notes[0]!.commitment, arrived.incoming[0]!.commitment);
for (const [person, amount] of [[payee, paidAmount],[payer,pair ? 3000000n : 4000000n]] as const) {
  const notes = await scan(person.keys);
  assert.deepEqual(await scan(person.restore()), notes);
  assert.deepEqual(notes.map(n => n.amount), [amount]);
  const before = await balance(TEST_VAULT.contract);
  const wallet = await balance(person.address);
  const tx = await person.run({ kind: "cash", amount, symbol, commitment: notes[0]!.commitment });
  assert.equal(await balance(TEST_VAULT.contract), before - amount);
  if (symbol === "USDC") assert.equal(await balance(person.address), wallet + amount);
  assert.ok(tx.status === "SUCCESS" && tx.returnValue && scValToNative(tx.returnValue) === amount);
  const restored = await statement(person.restore());
  assert.deepEqual(await statement(person.keys), restored);
  assert.equal(restored.notes.length, 0);
  assert.deepEqual(restored.activity.map(r => r.label), person === payer
    ? ["Cashed out", "Sent", ...deposits.map(() => "Shielded")] : ["Cashed out", "Received"]);
  if (person === payee) assert.equal(restored.activity[1]!.status, "final");
  if (person === payer) {
    assert.equal(restored.activity[1]!.inputs, pair ? 2 : 1);
    assert.equal(restored.activity[1]!.amount, pair ? 7000000n : 6000000n);
  }
}
assert.equal(await balance(TEST_VAULT.contract), start);
console.log(symbol, pair ? "two notes" : "single note", "verified shield, recipient payment, securing it, change, both cash-outs and no spendable notes after restore");
