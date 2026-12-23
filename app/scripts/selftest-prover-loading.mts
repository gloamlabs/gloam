// Offline, real Groth16 proof. Run with tsx scripts/selftest-prover-loading.mts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { groth16 } from "snarkjs";
import { noteCommitmentPoseidon } from "@gloamtrade/sdk";
import { activeCircuitArtifacts } from "../src/lib/circuitArtifacts";
import { proveShieldInBrowser, provingNow } from "../src/lib/proveClient";

// Exercise the actual worker with local, pinned bytes and no wallet.
const workerFiles: string[] = [];
let response: { warmed?: boolean; error?: string } | undefined;
const worker = { onmessage: undefined as unknown as (e: { data: unknown }) => Promise<void>,
  postMessage: (r: typeof response) => { response = r; } };
const g = globalThis as Record<string, unknown>;
const originalSelf = g.self;
g.self = worker;
globalThis.fetch = async url => {
  const path = String(url);
  workerFiles.push(path);
  assert.match(path, /^\/circuits\/(pq\/)?[a-z0-9_.]+$/);
  return new Response(new Uint8Array(readFileSync(new URL(`../public${path}`, import.meta.url))));
};
await import("../src/lib/pq/worker");
const warm = worker.onmessage({ data: { id: 1, warm: ["transfer", "unshield"], base: "/circuits" } });
assert.equal(new Set(workerFiles).size, 5);
assert.equal(workerFiles.length, 5, "both circuits start all downloads together and share one prover");
await warm;
assert.ok(response?.warmed, response?.error);
g.self = originalSelf;

const a = activeCircuitArtifacts();
const files = (path: string) => readFileSync(new URL(`../public${path}`, import.meta.url));
const calls: string[] = [];
let valid = false;
globalThis.fetch = async (url) => {
  const path = String(url);
  calls.push(path);
  assert.ok(path === a.shieldWasm.path || path === a.shieldZkey.path);
  const bytes = files(path);
  if (!valid && path === a.shieldZkey.path) bytes[0] ^= 1;
  return new Response(new Uint8Array(bytes));
};
const secret = 2345n;
const amount = 1234n;
const asset = "0x20C0000000000000000000000000000000000000";
const commitment = await noteCommitmentPoseidon(secret, amount, asset);
const input = { secret: String(secret), amount: String(amount), asset: String(BigInt(asset)), commitment: String(commitment) };
const prove = () => proveShieldInBrowser(input, { system: "groth16" });
const bad = prove();
assert.equal(provingNow(), true);
assert.deepEqual(calls, [a.shieldWasm.path, a.shieldZkey.path], "both reads start before either resolves");
await assert.rejects(bad, /hash mismatch/);
assert.equal(provingNow(), false);
valid = true;
const first = await prove();
assert.equal(provingNow(), false);
assert.equal(calls.length, 4, "only the failed key is loaded again after the mismatch and cache retry");
const second = await prove();
assert.equal(calls.length, 4, "no second lookup by the proof library or the next proof");
const vk = JSON.parse(files(a.shieldVkey.path).toString());
for (const result of [first, second]) {
  assert.ok(result.proof && await groth16.verify(vk, result.publicSignals, result.proof));
}
assert.notEqual(first.proofBytes, second.proofBytes);
console.log("Parallel loads, fingerprint refusal, retry, warm reuse and two verified proofs passed.");
process.exit(0);
