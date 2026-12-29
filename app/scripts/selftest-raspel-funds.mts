// Run from app with ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-raspel-funds.mts
// Synthetic tree and test circuit only. No RPC, account or submitted payment.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { groth16 } from "snarkjs";
import {
  buildFundsWitness, buildReceiptWitness, fieldToHex, IncrementalMerkleTreePoseidon, noteCommitmentPoseidon,
  proofContext, type PoseidonMerklePath,
} from "@gloamtrade/sdk";
import { fundsPredicate, plannedFunds, reviewFunds, plannedReceipt, reviewReceipt } from "../src/lib/raspel/funds";
import type { FundsProof, PaymentProof, ProveFundsArgs } from "../src/lib/proofs/types";

const tree = new IncrementalMerkleTreePoseidon();
const secret = 123456n;
const amount = 1n << 80n;
const first = (1n << 64n) + 1n;
const asset = "0x0000000000000000000000000000000000000000";
const index = await tree.insert(await noteCommitmentPoseidon(secret, amount, asset));
const path = await tree.path(index) as PoseidonMerklePath;
const vkey = JSON.parse(readFileSync("public/circuits/funds_vkey.json", "utf8"));

async function build(threshold: bigint, verifier: string): Promise<FundsProof> {
  const fields = {
    v: 1, kind: "funds", chainId: 46630, pool: "0x72406D9597807A46f730d8b4fDBC5aC45Dc1d740",
    asset, verifier, expiresAt: 2_000_000_000,
  } as const;
  const w = await buildFundsWitness({
    asset, threshold, context: proofContext(fields),
    notes: [{ secretHex: fieldToHex(secret), amount, path }],
  });
  assert.equal(w.blocker, null);
  const { proof, publicSignals } = await groth16.fullProve(
    w.circomInput, "public/circuits/funds.wasm", "public/circuits/funds_final.zkey",
  );
  assert.deepEqual(publicSignals, w.publicSignals);
  assert.equal(await groth16.verify(vkey, publicSignals, proof), true);
  return {
    ...fields, proof, publicSignals, threshold: threshold.toString(), root: fieldToHex(path.root),
    nullifiers: w.publicInputs.nullifiers.filter(n => n !== 0n).map(fieldToHex),
  };
}

const p = await build(first, "First reader");
const statement = await fundsPredicate(p);
assert.deepEqual(await fundsPredicate(await build(first, "Next reader")), statement);
const next = await fundsPredicate(await build(first + 1n, "Next reader"));
assert.deepEqual(next.subjects, statement.subjects);
assert.notEqual(next.predicate, statement.predicate);
assert.deepEqual(Object.keys(statement).sort(), ["predicate", "subjects"]);
assert.match(statement.subjects[0]!, /^[0-9a-f]{64}$/);
assert.match(statement.predicate, /^[0-9a-f]{64}$/);
await assert.rejects(fundsPredicate({ ...p, threshold: "1" }));
await assert.rejects(fundsPredicate({ ...p, verifier: "Changed" }));
await assert.rejects(fundsPredicate({ ...p, nullifiers: [] }));
await assert.rejects(fundsPredicate({ ...p, chainId: 1 }));
const {chainId,pool,verifier,expiresAt}=p;
const request: Required<ProveFundsArgs> = {
  chainId, pool, asset, verifier, expiresAt, threshold: first,
  notes: [{
    chainId, pool, asset, id:"synthetic", createdAt:1, bound:true, scheme:"poseidon",
    secret:fieldToHex(secret), commitment:fieldToHex(await noteCommitmentPoseidon(secret,amount,asset)),
    amountWei:amount.toString(),
  }],
};
assert.deepEqual(await plannedFunds(request,false), statement);
assert.notDeepEqual(await plannedFunds(request,true), statement);
const events: string[] = [];
const saved = async () => { events.push("saved"); return true; };
const never = async (): Promise<never> => assert.fail("unexpected prover call");
const approved=await reviewFunds(request,false,saved,async () => {events.push("proved"); return p;});
assert.equal(approved.kind,"ready");
assert.deepEqual(events,["saved","proved"]);
events.length=0;
const high={...request,threshold:amount+1n};
assert.equal((await reviewFunds(high,false,saved,never)).kind,"short");
assert.deepEqual(events,["saved"]);
for(const req of [request,high]){
  const guarded = {...req,notes:[{...req.notes[0]!,get amountWei():string {throw new Error("amount read too early");}}]};
  assert.equal((await reviewFunds(guarded,false,async()=>false,never)).kind,"blocked");
  await assert.rejects(reviewFunds(guarded,false,async()=>{throw new Error("disk full");},never),/disk full/);
}
await assert.rejects(reviewFunds({...request,threshold:first+1n},false,saved,async()=>p),/differs/);
await assert.rejects(reviewFunds({...request,verifier:"Other"},false,saved,async()=>p),/differs/);
await assert.rejects(reviewFunds({...request,expiresAt:expiresAt+1},false,saved,async()=>p),/differs/);
await assert.rejects(plannedFunds({...request,notes:[...request.notes,...request.notes]},false));
await assert.rejects(plannedFunds({...request,threshold:1n<<128n},false));
await assert.rejects(plannedFunds({...request,chainId:1},false));
const receipt = { chainId, pool, note: request.notes[0]!, reveal: false, minAmount: 30000n, verifier, expiresAt } as const;
const asked = await plannedReceipt(receipt, false);
const aggregate = await plannedFunds({ ...request, threshold: 33000n }, false);
assert.deepEqual(asked.subjects, aggregate.subjects);
assert.notEqual(asked.predicate, aggregate.predicate);
assert.notEqual(asked.predicate, (await plannedFunds({ ...request, threshold: 30000n }, false)).predicate);
for (const minAmount of [30000n, amount + 1n]) {
  const guarded = { ...receipt, minAmount, note: { ...receipt.note, get amountWei(): string { throw new Error("early read"); } } };
  assert.equal((await reviewReceipt(guarded, false, async () => false, never)).kind, "blocked");
  await assert.rejects(reviewReceipt(guarded, false, async () => { throw new Error("disk full"); }, never), /disk full/);
}
events.length = 0;
assert.equal((await reviewReceipt({ ...receipt, minAmount: amount + 1n }, false, saved, never)).kind, "short");
assert.deepEqual(events, ["saved"]);
const fields = { v: 1, kind: "payment", chainId, pool, verifier, expiresAt } as const;
const witness = await buildReceiptWitness({
  secretHex: fieldToHex(secret), amount, asset, path, reveal: false, minAmount: 30000n, context: proofContext(fields),
});
const { proof, publicSignals } = await groth16.fullProve(
  witness.circomInput, "public/circuits/receipt.wasm", "public/circuits/receipt_final.zkey",
);
assert.equal(await groth16.verify(JSON.parse(readFileSync("public/circuits/receipt_vkey.json", "utf8")), publicSignals, proof), true);
const completed: PaymentProof = { ...fields, asset, commitment: fieldToHex(witness.publicInputs.commitment),
  txHash: null, amount: null, minAmount: "30000", proof, publicSignals };
assert.equal((await reviewReceipt(receipt, false, saved, async () => completed)).kind, "ready");
await assert.rejects(reviewReceipt(receipt, false, saved, async () => ({ ...completed, minAmount: "30001" })), /differs/);
console.log("Save ordering and proof binding verified with three funds proofs and one receipt.");
process.exit(0);
