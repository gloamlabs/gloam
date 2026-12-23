/** Offline. Set GLOAM_CIRCUITS_DIR to app/public/circuits and run with tsx. */
import './stub-images.mts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { IncrementalMerkleTreePoseidon, generateReceiveKey, hexToField, pqWasmBackend, PQ_ARTIFACTS } from '@gloamtrade/sdk';
import { CIRCUITS, PQ_CIRCUITS } from '../src/money/prover/artifacts';
import { ENGINE_SOURCE } from '../src/money/prover/engine.generated';
import { answer, attach, request } from '../src/money/prover/host';
import { BRIDGE, RUNNER } from '../src/money/prover/page';
import { SNARKJS_SOURCE } from '../src/money/prover/snarkjs.generated';
import type { EngineAnswer, PoolRef, SpendNote } from '../src/money/prover/types';

const dir = process.env.GLOAM_CIRCUITS_DIR;
if (!dir) throw new Error('Set GLOAM_CIRCUITS_DIR to app/public/circuits');
const f = PQ_CIRCUITS.transfer;
const files = [f.prover, f.blob, f.wasm];
const raw = (file: { url: string }) => readFileSync(dir + '/' + file.url.split('/circuits/')[1]);
const reads: string[] = [];
let corrupt = true;
globalThis.fetch = async input => {
  const file = files.find(x => x.url === String(input));
  assert.ok(file, 'Only local transfer artifacts are allowed');
  reads.push(file.url);
  const bytes = raw(file);
  if (corrupt && file === f.blob) bytes[0] ^= 1;
  return new Response(new Uint8Array(bytes));
};

// Use the same bridge, runner and bundled money engine as the phone.
const g = globalThis as Record<string, unknown>;
g.window = globalThis;
g.self = globalThis;
g.Worker = class {
  constructor() {
    throw new Error('No workers here');
  }
};
g.ReactNativeWebView = {
  postMessage: (raw: string) => {
    if (answer(raw) === 'ready') attach((js) => void vm.runInThisContext(js));
  },
};
for (const src of [SNARKJS_SOURCE, RUNNER, ENGINE_SOURCE, BRIDGE]) vm.runInThisContext(src);
const ask = <K extends keyof EngineAnswer>(req: { op: K } & Record<string, unknown>) => request<EngineAnswer[K]>(req as never);

const warm = () => ask({ op: 'warm', files, transfer: f });
await assert.rejects(warm(), /fingerprint mismatch/i);
corrupt = false;
assert.equal((await warm()).loaded, files.length);
assert.equal(reads.length, 4, 'retry just the failed download');
assert.equal(reads.filter(url => url === f.blob.url).length, 2);

const pool: PoolRef = { chainId: 84532, pool: '0x0000000000000000000000000000000000000020', rpc: [], proofSystem: 'pq' };
const asset = '0x0000000000000000000000000000000000000001';
const amount = 5_000_000n; // 5 USDC
const made = await ask({ op: 'makeNote', amountWei: amount.toString(), asset });
const tree = new IncrementalMerkleTreePoseidon();
await tree.init();
for (let i = 1n; i <= 3n; i++) await tree.insert(i * 7_000_001n);
const leafIndex = await tree.insert(hexToField(made.commitment));
const p = await tree.path(leafIndex);
const path = { leafIndex: p.leafIndex, leaf: p.leaf.toString(), pathElements: p.pathElements.map(String), pathIndices: p.pathIndices.map(String), root: p.root.toString() };
const note: SpendNote = { secret: made.secret, commitment: made.commitment, amountWei: amount.toString(), asset };

const key = await generateReceiveKey({ postQuantum: true });
const send = {
  op: 'proveSend' as const, ...pool, kind: 'pay', note, path,
  amountPayWei: '2000000', tag: key.tag, files: CIRCUITS.transfer, pq: PQ_CIRCUITS,
};
const pay = await ask(send);
assert.equal(reads.length, 4, 'a warm send must not refetch the files');
const r = pay.relay;
assert.equal(r.action, 'transfer');
const verifier = await pqWasmBackend(raw(f.prover));
await verifier.loadCircuit('transfer', raw(f.blob));
assert.ok(await verifier.verify('transfer', r.proof, [r.root, r.nullifier, ...r.commitments].map(BigInt)));
// Cross-check the proof made in the bundled WebView against the SDK
// verifier that earlier mobile clients and web sessions already have.
const old = readFileSync(dir + '/' + PQ_ARTIFACTS.prover.file);
assert.equal(createHash('sha256').update(old).digest('hex'), PQ_ARTIFACTS.prover.sha256);
const previous = await pqWasmBackend(old);
await previous.loadCircuit('transfer', raw(f.blob));
assert.ok(await previous.verify('transfer', r.proof, [r.root, r.nullifier, ...r.commitments].map(BigInt)));
console.log('Warm transfer passed fingerprint refusal, retry, reuse and both verifiers.');
