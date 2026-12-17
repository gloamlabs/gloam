// After the Rust archive rehearsal, verify those same response bytes in the app.
// No wallet, RPC or signing. Pass the trusted local snapshot as the only argument.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Address, scValToNative, xdr } from "@stellar/stellar-sdk/base";
import { TEST_VAULT } from "../src/lib/stellarPrivate/deployment";
import { computeScan } from "../src/lib/stellarPrivate/scanEngine";
import { historyReader } from "../src/lib/stellarPrivate/history";

type Call = { method: string; invocation: string; result: string };
const snapshot: { ledger: number; calls: Call[] } = JSON.parse(readFileSync(process.argv[2]!, "utf8"));
assert.ok(snapshot.ledger >= TEST_VAULT.ledger);
const pages = snapshot.calls.filter(c => c.method === "history");
let reads = 0;
const page = async (cursor: Uint8Array) => {
  const row = pages[reads++];
  assert.ok(row, "Missing history page");
  const op = xdr.HostFunction.fromXDR(row.invocation, "hex");
  assert.ok(op.type === "hostFunctionTypeInvokeContract");
  assert.equal(Address.fromScAddress(op.value.contractAddress).toString(), TEST_VAULT.contract);
  assert.equal(op.value.functionName.toString(), "history");
  assert.equal(op.value.args.length, 1);
  assert.deepEqual(Buffer.from(cursor), Buffer.from(scValToNative(op.value.args[0]!)));
  return scValToNative(xdr.ScVal.fromXDR(row.result, "hex"));
};
const read = historyReader();
const history = await read(page);
assert.equal(reads, pages.length);
assert.equal(history.spent.size, snapshot.calls.filter(c => c.method === "is_spent").length);
assert.equal(history.tree.size, snapshot.calls.filter(c => c.method === "is_seen").length);
reads = 0;
const accelerated = await historyReader(async job => computeScan(job))(page);
assert.deepEqual(accelerated, history);
reads = 0;
assert.equal(await read(page), history);
assert.equal(reads, 1);
console.log(JSON.stringify({
  ledger: snapshot.ledger, pages: pages.length, records: history.events.length + history.withdrawals.length,
  commitments: history.tree.size, spent: history.spent.size, memos: history.memos.length, warmPages: reads,
}));
