// Run from app with ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-raspel-funds.mts
// Synthetic tree and test circuit only. No RPC, account or submitted payment.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { groth16 } from "snarkjs";
import {
  buildFundsWitness, fieldToHex, IncrementalMerkleTreePoseidon, noteCommitmentPoseidon,
  proofContext, type PoseidonMerklePath,
} from "@gloamtrade/sdk";
import { fundsPredicate } from "../src/lib/raspel/funds";
import type { FundsProof } from "../src/lib/proofs/types";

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
const repeat = await fundsPredicate(await build(first, "Next reader"));
assert.deepEqual(repeat, statement);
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
if (process.argv.includes("--emit-fixture")) {
  // Only the digests derived from this synthetic tree leave this test.
  console.log(JSON.stringify({ statement, repeat, next }));
} else {
  console.log("Three local proofs verified. Same minimum bound across readers, one-unit change distinguished above U64.");
}
// snarkjs keeps its worker pool alive after verification.
process.exit(0);
