// Run explicitly with npx tsx scripts/stellar-testnet.mts testnet XLM (or USDC).
// Ephemeral testnet accounts only. No wallet credentials, recovery codes or witness data logged.
import assert from "node:assert/strict";
import { Keypair, Asset, Networks, Operation, Transaction, TransactionBuilder, Address, scValToNative } from "@stellar/stellar-sdk/base";
import { Server } from "@stellar/stellar-sdk/rpc";
import { activate, ISSUER, enableUsdc, type SignTrust } from "../src/lib/stellarWallet";
import { execute, scan, type Intent } from "../src/lib/stellarPrivate/flow";
import { newBackup, openKeys } from "../src/lib/stellarPrivate/keys";
import { loadFiles, proveLocal } from "../src/lib/stellarPrivate/proofEngine";
import { TEST_VAULT } from "../src/lib/stellarPrivate/deployment";
import type { Job } from "../src/lib/stellarPrivate/prover";

const symbol = process.argv[3];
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
  return { address, key, restore,
    run: async (intent: Intent) => {
      const hash = await execute({ keys: restore(), intent, prove, signal, progress: console.log,
        pending: (h, stage) => { console.log(stage ? "stage" : intent.kind, h); } }, sign);
      const tx = await server.getTransaction(hash);
      assert.equal(tx.status, "SUCCESS");
      return tx;
    },
  };
}
const payer = await participant(), payee = await participant();
if (symbol === "USDC") {
  const tx = new TransactionBuilder(await server.getAccount(payer.address), { fee: "1000", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.pathPaymentStrictReceive({sendAsset: Asset.native(), sendMax: "10", destination: payer.address,
      destAsset: new Asset("USDC", ISSUER), destAmount: "1", path: []})).setTimeout(120).build();
  tx.sign(payer.key);
  const sent = await server.sendTransaction(tx);
  assert.equal(sent.status, "PENDING");
  assert.equal((await server.pollTransaction(sent.hash)).status, "SUCCESS");
}

async function balance(address: string) {
  const tx = new TransactionBuilder(await server.getAccount(payer.address), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({contract: TEST_VAULT.assets[symbol as "XLM" | "USDC"], function: "balance",
      args: [Address.fromString(address).toScVal()]})).setTimeout(60).build();
  const sim = await server.simulateTransaction(tx);
  if (!("result" in sim) || !sim.result) throw Error("Balance unavailable");
  return BigInt(scValToNative(sim.result.retval));
}
const start = await balance(TEST_VAULT.contract);
await payer.run({ kind: "shield", amount: 10000000n, symbol });
assert.equal(await balance(TEST_VAULT.contract), start + 10000000n);
assert.deepEqual((await scan(payer.restore())).map(n => n.amount), [10000000n]);
await payer.run({ kind: "send", amount: 6000000n, symbol, tag: payee.restore().tag });
for (const [person, amount] of [[payee,6000000n],[payer,4000000n]] as const) {
  const notes = await scan(person.restore());
  assert.deepEqual(notes.map(n => n.amount), [amount]);
  const before = await balance(TEST_VAULT.contract);
  const wallet = await balance(person.address);
  const tx = await person.run({ kind: "cash", amount, symbol, commitment: notes[0]!.commitment });
  assert.equal(await balance(TEST_VAULT.contract), before - amount);
  if (symbol === "USDC") assert.equal(await balance(person.address), wallet + amount);
  assert.ok(tx.status === "SUCCESS" && tx.returnValue && scValToNative(tx.returnValue) === amount);
  assert.equal((await scan(person.restore())).length, 0);
}
assert.equal(await balance(TEST_VAULT.contract), start);
console.log(symbol, "verified shield, recipient payment, change, both cash-outs and no spendable notes after restore");
