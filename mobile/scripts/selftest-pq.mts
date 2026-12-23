/**
 * Post-quantum proofs on the phone: the money engine makes them the way the
 * phone runs it (the WebView page's scripts evaluated as-is, the app's request
 * queue on the other side of postMessage), with the prover's WebAssembly and the
 * circuit blobs gloam.trade serves, and each is checked against the verifier
 * Base's new vault calls (eth_call, read only).
 *
 * The notes spent here live in a tree of this test's own, so nothing real is
 * touched and nothing is sent.
 *
 *  - the versioned prover matches the web build and uses the SDK's circuits
 *  - a deposit proof (shield) for the new vault, about 60 KB, that its shield
 *    verifier accepts, and refuses with another amount
 *  - a private payment (transfer), about 150 KB, the relay body naming the new
 *    vault; the vault's verifier accepts it and refuses it with the outputs swapped
 *  - a payment to a post-quantum Gloam address (gloamr2): sealed with ML-KEM and
 *    P-256, opened with that key only
 *  - a whole-note cash out (unshield) the verifier accepts
 *  - a move from the old vault: the old note's Groth16 unshield to the escrow the
 *    move router names, and the new note's post-quantum shield, each accepted by
 *    its own vault's verifier, and the relay body as the web posts it
 *  - how long each took and how much WebAssembly memory proving used
 *
 * Run: npx tsx scripts/selftest-pq.mts
 * (on a slow connection: GLOAM_CIRCUITS_DIR=<a checkout>/app/public/circuits npx tsx scripts/selftest-pq.mts)
 */
import './stub-images.mts';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  CIRCUIT_SHA256,
  IncrementalMerkleTreePoseidon,
  PQ_ARTIFACTS,
  VAULT_MOVE_ROUTER_ABI,
  decodeNotePackage,
  fieldToHex,
  generateReceiveKey,
  hexToField,
  noteCommitmentPoseidon,
  openSealedTicket,
  classicReceiveTag,
  sealToReceiveTag,
  toField,
} from '@gloamtrade/sdk';
import { createPublicClient, fallback, http, type Address, type Hex } from 'viem';
import { base } from 'viem/chains';

import { GLOAM_ORIGIN, MONEY_NETWORKS, oldVaultNetwork } from '../src/money/config';
import { engine as appEngine } from '../src/money/engine';
import { CIRCUITS, PQ_CIRCUITS } from '../src/money/prover/artifacts';
import { ENGINE_SOURCE } from '../src/money/prover/engine.generated';
import { answer, attach, request } from '../src/money/prover/host';
import { BRIDGE, RUNNER } from '../src/money/prover/page';
import { SNARKJS_SOURCE } from '../src/money/prover/snarkjs.generated';
import type { EngineAnswer, PoolRef, SpendNote } from '../src/money/prover/types';
import { openWithKeys } from '../src/money/incoming';
import { isPqTag } from '../src/money/names';
import { classifyRecipient, poolOf } from '../src/money/spend';

/** The installed SDK's version: the bundled engine must be built from it. */
const SDK_VERSION = (JSON.parse(readFileSync(new URL('../node_modules/@gloamtrade/sdk/package.json', import.meta.url), 'utf8')) as { version: string }).version;

let checks = 0;
const ok = (c: unknown, m: string) => {
  if (!c) {
    console.error('FAIL:', m);
    process.exit(1);
  }
  checks++;
};

// With GLOAM_CIRCUITS_DIR set, circuit files come from disk instead of gloam.trade (still checked by fingerprint).
const localCircuits = process.env.GLOAM_CIRCUITS_DIR;
if (localCircuits) {
  const { readFileSync } = await import('node:fs');
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const m = url.match(/^https:\/\/www\.gloam\.trade\/circuits\/(.+)$/);
    if (m) return new Response(readFileSync(`${localCircuits}/${m[1]}`));
    return real(input, init);
  }) as typeof fetch;
}

// The prover is newer than the installed SDK. Check its release pin independently.
for (const c of ['shield', 'transfer', 'unshield'] as const) {
  const f = PQ_CIRCUITS[c];
  ok(f.prover.url === `${GLOAM_ORIGIN}/circuits/pq/pq_prover_3f9b92b9.wasm` && f.prover.sha256 === '3f9b92b9e53e2394d88d5be11d783bc699b0d5f6458439577a72db7dbd066f20', `${c}: the prover matches the web release`);
  ok(f.blob.url === `${GLOAM_ORIGIN}/circuits/${PQ_ARTIFACTS.blob[c].file}` && f.blob.sha256 === PQ_ARTIFACTS.blob[c].sha256, `${c}: the blob is the SDK's`);
  ok(f.wasm.url === `${GLOAM_ORIGIN}/circuits/${c}.wasm` && f.wasm.sha256 === CIRCUIT_SHA256.wasm[c], `${c}: the witness generator is the SDK's`);
}

// ---------------------------------------------------------------- the WebView, as this process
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

const pong = await ask({ op: 'ping' });
ok(pong.sdk === SDK_VERSION, `the engine carries SDK ${SDK_VERSION} (got ${pong.sdk})`);

// Base as the phone lists it: its new vault (post-quantum) and the old one it moved from.
const net = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
const old = oldVaultNetwork(net)!;
ok(net.proofSystem === 'pq' && old.proofSystem === 'groth16', 'Base: a post-quantum vault and a Groth16 one');
const usdc = net.stables.find((t) => t.symbol === 'USDC')!;
const client = createPublicClient({ chain: base, transport: fallback(net.rpc.map((u) => http(u, { timeout: 60_000 }))) });

const vaultAbi = [
  { type: 'function', name: 'verifier', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'shieldVerifier', stateMutability: 'view', inputs: [], outputs: [{ type: 'address' }] },
  { type: 'function', name: 'verify', stateMutability: 'view', inputs: [{ name: 'proof', type: 'bytes' }, { name: 'publicInputs', type: 'uint256[]' }], outputs: [{ type: 'bool' }] },
] as const;
const [spendVerifier, shieldVerifier, oldSpendVerifier] = await Promise.all([
  client.readContract({ address: net.pool, abi: vaultAbi, functionName: 'verifier' }),
  client.readContract({ address: net.pool, abi: vaultAbi, functionName: 'shieldVerifier' }),
  client.readContract({ address: old.pool, abi: vaultAbi, functionName: 'verifier' }),
]);
const verifyWith = (verifier: Address, proof: Hex, inputs: bigint[]) =>
  client.readContract({ address: verifier, abi: vaultAbi, functionName: 'verify', args: [proof, inputs] }).catch((e: Error) => {
    console.error('  verify call failed:', e.message.split('\n')[0]);
    return false;
  });

const costs: string[] = [];
const cost = (what: string, c: { loadMs: number; proveMs: number; pq?: { proofs: number; proofBytes: number; wasmBytes: number } }) => {
  const mb = c.pq ? (c.pq.wasmBytes / 2 ** 20).toFixed(1) : '-';
  costs.push(`${what}: files ${c.loadMs} ms, prove ${c.proveMs} ms, proof ${c.pq ? Math.round(c.pq.proofBytes / 1024) : '-'} KB, wasm memory ${mb} MB`);
};

// ---------------------------------------------------------------- 2. a deposit proof for the new vault
const amount = 5_000_000n; // 5 USDC
const made = await ask({ op: 'makeNote', amountWei: amount.toString(), asset: usdc.address });
// Through the app's own wrapper (src/money/engine.ts), as Add calls it for a post-quantum vault.
const shield = await appEngine.proveShield(made, amount, usdc.address, 'pq');
cost('deposit (shield)', shield);
const shieldBytes = (shield.proofBytes.length - 2) / 2;
ok(shield.pq?.proofs === 1 && shieldBytes > 30_000 && shieldBytes < 100_000, `a post-quantum deposit proof (${shieldBytes} bytes)`);
const shieldInputs = [hexToField(made.commitment), amount, toField(BigInt(usdc.address))];
ok(shield.publicSignals.join() === shieldInputs.map(String).join(), 'its public signals are the commitment, amount and asset');
ok(await verifyWith(shieldVerifier, shield.proofBytes, shieldInputs), "Base's new vault's shield verifier accepts it");
ok(!(await verifyWith(shieldVerifier, shield.proofBytes, [shieldInputs[0], amount + 1n, shieldInputs[2]])), 'and refuses it with another amount');
const g16 = await appEngine.proveShield(made, amount, usdc.address);
ok(!g16.pq && (g16.proofBytes.length - 2) / 2 === 256, 'the same note for an old vault is a Groth16 proof (256 bytes)');

// ---------------------------------------------------------------- a note in a tree of our own
const tree = new IncrementalMerkleTreePoseidon();
await tree.init();
for (let i = 1n; i <= 3n; i++) await tree.insert(i * 7_000_001n);
const leafIndex = await tree.insert(hexToField(made.commitment));
const p = await tree.path(leafIndex);
const path = { leafIndex: p.leafIndex, leaf: p.leaf.toString(), pathElements: p.pathElements.map(String), pathIndices: p.pathIndices.map(String), root: p.root.toString() };
const note: SpendNote = { secret: made.secret, commitment: made.commitment, amountWei: amount.toString(), asset: usdc.address };
const pool: PoolRef = poolOf(net);
ok(pool.proofSystem === 'pq' && pool.pool.toLowerCase() === net.pool.toLowerCase(), 'the spend names the new vault and its proof system');

// ---------------------------------------------------------------- 3. a private payment, post-quantum
const key = await generateReceiveKey({ postQuantum: true });
ok(key.tag.startsWith('gloamr2.') && Boolean(key.mlkemSeed), 'a post-quantum Gloam address (gloamr2)');
const pay = await ask({ op: 'proveSend', ...pool, kind: 'pay', note, path, amountPayWei: '2000000', tag: key.tag, payNote: 'Invoice 9', part: { id: 'a1b2c3d4', index: 1, count: 2 }, files: CIRCUITS.transfer, pq: PQ_CIRCUITS });
cost('private send (transfer)', pay);
const r = pay.relay;
ok(r.action === 'transfer', 'a transfer');
if (r.action !== 'transfer') process.exit(1);
const payBytes = (r.proof.length - 2) / 2;
ok(payBytes > 100_000 && payBytes <= 256 * 1024, `a post-quantum transfer proof (${payBytes} bytes, over one transaction's size on most chains)`);
ok(r.pool?.toLowerCase() === net.pool.toLowerCase(), 'the relay body names the new vault');
const tIn = [BigInt(r.root), BigInt(r.nullifier), BigInt(r.commitments[0]), BigInt(r.commitments[1])];
ok(await verifyWith(spendVerifier, r.proof, tIn), "Base's new vault's verifier accepts the transfer proof");
ok(!(await verifyWith(spendVerifier, r.proof, [tIn[0], tIn[1], tIn[3], tIn[2]])), 'and refuses it with the outputs swapped');
ok(!(await verifyWith(oldSpendVerifier, r.proof, tIn)), "the old vault's verifier does not take it");
ok(pay.sealed?.startsWith('gloam2t.') && pay.memo, 'sealed to the post-quantum address, with a memo');
const opened = decodeNotePackage(await openSealedTicket(pay.sealed!, key));
ok(opened.part?.id === 'a1b2c3d4' && opened.part.index === 1 && opened.part.count === 2, 'multi-part metadata survives the actual engine and SDK decryption');
ok(opened.amountWei === '2000000' && opened.secret.toLowerCase() === pay.payment.secret.toLowerCase() && opened.note === 'Invoice 9', 'it opens with that key, and carries the payment');
const classic = await generateReceiveKey({ postQuantum: false });
const otherOpens = await openSealedTicket(pay.sealed!, { ...classic, mlkemSeed: (await generateReceiveKey({ postQuantum: true })).mlkemSeed }).then(
  () => true,
  () => false,
);
ok(!otherOpens, 'another key does not open it');
// The phone's own opener (incoming openSealedPq, @noble/post-quantum in the app) reads the same ticket.
const mine = openWithKeys(pay.sealed!, [{ privateJwk: key.privateJwk as JsonWebKey, mlkemSeed: key.mlkemSeed }]);
ok(mine !== null && decodeNotePackage(mine).secret.toLowerCase() === pay.payment.secret.toLowerCase(), "the phone's incoming reader opens the post-quantum ticket");
ok(openWithKeys(pay.sealed!, [{ privateJwk: key.privateJwk as JsonWebKey }]) === null, 'not without the ML-KEM half');
ok(openWithKeys(pay.sealed!, [{ privateJwk: classic.privateJwk as JsonWebKey, mlkemSeed: (await generateReceiveKey({ postQuantum: true })).mlkemSeed }]) === null, 'nor with another key');
const classicTicket = await sealToReceiveTag('gloam1.x', classic.tag);
ok(openWithKeys(classicTicket, [{ privateJwk: classic.privateJwk as JsonWebKey, mlkemSeed: key.mlkemSeed }]) === 'gloam1.x', 'a classic ticket still opens with the P-256 key');
const toItsGloamr1 = await sealToReceiveTag('gloam1.y', classicReceiveTag(key.tag)!);
ok(openWithKeys(toItsGloamr1, [{ privateJwk: key.privateJwk as JsonWebKey, mlkemSeed: key.mlkemSeed }]) === 'gloam1.y', 'and a payment to the same key in its gloamr1 form opens too');
ok(isPqTag(key.tag) && !isPqTag(key.tag.slice(0, -4)) && classifyRecipient(key.tag).kind === 'gloam', 'Send takes a gloamr2 address, and refuses a cut one');
const opensNote = async (n: { secret: string; commitment: string; amountWei: string; asset: string }) =>
  fieldToHex(await noteCommitmentPoseidon(hexToField(n.secret), BigInt(n.amountWei), n.asset)).toLowerCase() === n.commitment.toLowerCase();
ok((await opensNote(pay.payment)) && (await opensNote(pay.change)), 'the payment and the change open in the SDK');

// ---------------------------------------------------------------- 4. a whole-note cash out, post-quantum
const to = '0x2222222222222222222222222222222222222222' as Address;
const cash = await ask({ op: 'proveCashOut', ...pool, note, to, path, files: CIRCUITS.unshield, pq: PQ_CIRCUITS });
cost('cash out (unshield)', cash);
const u = cash.relay;
ok(u.action === 'unshield', 'an unshield');
if (u.action !== 'unshield') process.exit(1);
const uIn = [BigInt(u.root), BigInt(u.nullifier), toField(BigInt(u.asset)), BigInt(u.amount), BigInt(u.to)];
ok(await verifyWith(spendVerifier, u.proof, uIn), "Base's new vault's verifier accepts the cash out proof");
ok(!(await verifyWith(spendVerifier, u.proof, [uIn[0], uIn[1], uIn[2], uIn[3], BigInt('0x3333333333333333333333333333333333333333')])), 'and refuses it to another address');
ok(cash.fee.bps >= 0 && BigInt(cash.fee.receives) + BigInt(cash.fee.fee) === amount, 'the live fee and what arrives add up');

// ---------------------------------------------------------------- 5. a move from the old vault
const oldPool: PoolRef = poolOf(old);
ok(oldPool.proofSystem === 'groth16' && net.moveRouter != null, 'the old vault proves Groth16, and Base has a move router');
const move = await ask({ op: 'proveMove', ...oldPool, note, path, router: net.moveRouter!, files: { unshield: CIRCUITS.unshield }, pq: PQ_CIRCUITS });
cost('move to the new vault (Groth16 unshield + shield)', move);
const mv = move.relay;
ok(
  JSON.stringify(Object.keys(mv)) === JSON.stringify(['action', 'chainId', 'unshieldProof', 'root', 'nullifier', 'asset', 'amount', 'newCommitment', 'newAmount', 'shieldProof']),
  'the move body has the keys the web posts (relayMove)',
);
ok(mv.action === 'move' && mv.amount === amount.toString() && BigInt(mv.newAmount) === amount - BigInt(move.fee), 'whole note in, less the old vault fee out');
ok((mv.unshieldProof.length - 2) / 2 === 256 && (mv.shieldProof.length - 2) / 2 > 30_000, 'a Groth16 unshield and a post-quantum shield');
const escrow = await client.readContract({
  address: net.moveRouter!,
  abi: VAULT_MOVE_ROUTER_ABI,
  functionName: 'escrowFor',
  args: [mv.nullifier, mv.asset, BigInt(mv.amount), mv.newCommitment, BigInt(mv.newAmount)],
});
ok(escrow.toLowerCase() === move.escrow.toLowerCase(), "the escrow is the move router's own");
const mUn = [BigInt(mv.root), BigInt(mv.nullifier), toField(BigInt(mv.asset)), BigInt(mv.amount), BigInt(escrow)];
ok(await verifyWith(oldSpendVerifier, mv.unshieldProof, mUn), "the old vault's verifier accepts the unshield to the escrow");
const mSh = [BigInt(mv.newCommitment), BigInt(mv.newAmount), toField(BigInt(mv.asset))];
ok(await verifyWith(shieldVerifier, mv.shieldProof, mSh), "the new vault's shield verifier accepts the new note's proof");
ok(await opensNote(move.fresh) && move.fresh.commitment.toLowerCase() === mv.newCommitment.toLowerCase(), 'the new note opens and is the one moved into');

console.log(costs.map((c) => `  ${c}`).join('\n'));
console.log(`selftest-pq: ${checks} checks passed`);
process.exit(0);
