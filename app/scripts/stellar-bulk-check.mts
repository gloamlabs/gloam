import assert from "node:assert/strict";
import { Account, Networks, Operation, scValToNative, TransactionBuilder, xdr } from "@stellar/stellar-sdk/base";
import { Api, Server } from "@stellar/stellar-sdk/rpc";
import { advanceIndex, type State } from "../src/lib/stellarPrivate/indexServer";
import { TEST_VAULT as vault } from "../src/lib/stellarPrivate/deployment";
import { historyReader } from "../src/lib/stellarPrivate/history";
import { recordBatch } from "../src/lib/stellarPrivate/recordBatch";

const s = new Server("https://soroban-testnet.stellar.org");
const t = performance.now();
let state: State = {};
for (let step = 0; step < 60 && !state.complete; step++) state = await advanceIndex(s, state);
const { complete } = state;
assert.ok(complete);
let pages = 0, batches = 0;
async function page(cursor: Uint8Array) {
  pages++;
  const tx = new TransactionBuilder(new Account(vault.owner, "0"), { networkPassphrase: Networks.TESTNET, fee: "1000" })
    .addOperation(Operation.invokeContractFunction({ contract: vault.contract, function: "history",
      args: [xdr.ScVal.scvBytes(cursor)] })).setTimeout(180).build();
  const r = await s.simulateTransaction(tx);
  if (!Api.isSimulationSuccess(r) || !r.result) throw Error("Incomplete page");
  return scValToNative(r.result.retval);
}
const bulk = recordBatch({getLedgerEntries: (...keys) => { batches++; return s.getLedgerEntries(...keys); }},
  async () => complete);
const a = performance.now();
const fast = await historyReader()(page, undefined, bulk);
const b = performance.now();
const fastPages = pages;
pages = 0;
const direct = await historyReader()(page);
const c = performance.now();
// Read a moment later, so it can hold more: others use this vault too.
assert.deepEqual(direct.events.slice(0, fast.events.length), fast.events);
assert.deepEqual(direct.withdrawals.slice(0, fast.withdrawals.length), fast.withdrawals);
console.log({ count: complete.ids.length, fastPages, batches, pages, indexMs: Math.round(a-t), fastMs: Math.round(b-a), directMs: Math.round(c-b) });
assert.ok(fastPages <= 3, "the directory covers all but the newest entries");
