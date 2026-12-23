/**
 * The move router with an exit (GloamVaultMigrate2) in the SDK (src/vaultMove.ts, src/pq.ts):
 *  - no chain has a router2 yet, and while none does every move is the first router's, byte for byte
 *  - with a router2, a move names an exit key made from the new note's secret, in escrowFor and migrate,
 *    and its finish names the same key
 *  - moveExitDigest is the contract's exitDigest (vectors from GloamVaultMigrate2 under forge), and the
 *    exit key's signature recovers to it, as the router's ecrecover reads it
 *  - buildVaultMoveExit refuses every recipient the router refuses, a note that isn't the move's, and a
 *    key that isn't the note's, before it signs
 *  - readMoveEscrow says when money waits for an exit; findMoveUnshieldTx finds what paid the escrow
 *  - the relay gets a v1 move as before, a v2 move with its router and exit key, and an exit only with
 *    the transaction that paid the escrow
 * Run after build:  node test/vaultMove.selftest.mjs
 */
import assert from "node:assert/strict";
import { gunzipSync } from "node:zlib";
import { decodeFunctionData, encodeAbiParameters, encodeFunctionData, keccak256, recoverAddress, toHex, zeroAddress } from "viem";
import {
  PQ_VAULTS,
  PROOF_STAGE_ADDRESS,
  VAULT_MOVE_ROUTER_ABI,
  VAULT_MOVE_ROUTER2_ABI,
  IncrementalMerkleTreePoseidon,
  buildVaultMove,
  buildVaultMoveExit,
  buildVaultMoveFinish,
  cashOutTargetProblem,
  exitAccount,
  findMoveUnshieldTx,
  isMoveWithExit,
  makeBoundNotePoseidon,
  moveExitAccount,
  moveExitDigest,
  moveExitRecipientProblem,
  moveRouterFor,
  pqNetwork,
  pqProver,
  pqVaultFor,
  readMoveEscrow,
  relayVaultMove,
  relayVaultMoveExit,
  stubPqBackend,
  fieldToHex,
} from "../dist/index.js";

let n = 0;
const ok = (c, m) => { assert.ok(c, m); n++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); n++; };
const low = (a) => a.toLowerCase();

const OLD = "0x39E28Cde55CAB798874746ac52cb4B5Cc99a0194";
const NEW = "0x1111111111111111111111111111111111111111";
const ROUTER = "0x2222222222222222222222222222222222222222";
const ROUTER2 = "0x5555555555555555555555555555555555555555";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WALLET = "0x4444444444444444444444444444444444444444";

// --- nothing is deployed: no router2 anywhere, and the first router stays in use
for (const [id, row] of Object.entries(PQ_VAULTS)) {
  eq(row.router2 ?? null, null, `chain ${id}: no router with an exit until it is deployed`);
  const v = pqVaultFor(Number(id));
  if (v) eq(v.router2, null, `chain ${id}: reads back without one`);
  const r = moveRouterFor(Number(id));
  if (v?.router) eq(r, { address: v.router, withExit: false }, `chain ${id}: moves go through the first router`);
  else eq(r, null, `chain ${id}: nothing to move through`);
}
const table1 = { 8453: { pool: NEW, deployBlock: 123, router: ROUTER } };
const table2 = { 8453: { pool: NEW, deployBlock: 123, router: ROUTER, router2: ROUTER2 } };
eq(moveRouterFor(8453, table2), { address: ROUTER2, withExit: true }, "once router2 is filled in, new moves go through it");
const net = { chainId: 8453, pool: OLD, deployBlock: 1n };
eq([pqNetwork(net, table1).moveRouter, pqNetwork(net, table1).moveRouter2], [ROUTER, null], "pqNetwork: the first router, no second");
eq([pqNetwork(net, table2).moveRouter, pqNetwork(net, table2).moveRouter2], [ROUTER, ROUTER2], "pqNetwork: both");
assert.throws(() => pqVaultFor(8453, { 8453: { pool: NEW, deployBlock: 1, router: ROUTER, router2: "0x12" } }), /router2 .* not an address/); n++;
assert.throws(() => pqVaultFor(8453, { 8453: { pool: NEW, deployBlock: 1, router: null, router2: ROUTER2 } }), /needs the first router/); n++;

// --- the exit key and digest, against the contract (forge, GloamVaultMigrate2 at ROUTER on chain 8453)
const ESCROW_V = "0x3333333333333333333333333333333333333333";
eq(
  moveExitDigest(8453, ROUTER, ESCROW_V, WALLET),
  "0xf926da5cc47b4cbcc003721db1dbbec31332af3ad74fecfa8d51df9329e4fcc2",
  "moveExitDigest is GloamVaultMigrate2.exitDigest"
);
const formula = keccak256(
  encodeAbiParameters(
    [{ type: "bytes32" }, { type: "uint256" }, { type: "address" }, { type: "address" }, { type: "address" }],
    [keccak256(toHex("gloam.vault-migrate.exit.v1")), 8453n, ROUTER, ESCROW_V, WALLET]
  )
);
eq(moveExitDigest(8453, ROUTER, ESCROW_V, WALLET), formula, "keccak256(abi.encode(EXIT_DOMAIN, chainid, router, escrow, recipient))");
ok(moveExitDigest(1, ROUTER, ESCROW_V, WALLET) !== formula, "another chain signs another digest");
ok(moveExitDigest(8453, ROUTER2, ESCROW_V, WALLET) !== formula, "another router too");
ok(moveExitDigest(8453, ROUTER, ESCROW_V, NEW) !== formula, "another recipient too");
const key99 = moveExitAccount(fieldToHex(99n));
eq(key99.address, "0x9eC087d3CBBFEFE833f3B355EEe4b3aD9Ca478B7", "the exit key of secret 99, as forge derives it from the same construction");
eq(moveExitAccount("0x63").address, key99.address, "the same note gives the same key however its secret is written");
ok(low(key99.address) !== low(exitAccount(fieldToHex(99n)).address), "a move's exit key is never a swap's, even from the same secret");
const sig99 = await key99.sign({ hash: formula });
eq(
  sig99,
  "0xec3ebd940b8bea7bce113577391031cf1a645d51305faa3c3d680475309adf26635953e5b6ed6c9b8b65745a7072bf1a2dc4bf1ebde90b7601c2fcf6c10763ae1b",
  "the signature is vm.sign's r, s, v (65 bytes, no message prefix)"
);
eq(await recoverAddress({ hash: formula, signature: sig99 }), key99.address, "and recovers to the exit key");

// --- a move, both ways, with the stub prover
const stub = stubPqBackend();
const files = async () => ({ blob: new Uint8Array([1]), wasm: new Uint8Array([2]) });
const proveShield = pqProver({ backend: stub, circuit: "shield", load: files });
const proveUnshield = pqProver({ backend: stub, circuit: "unshield", load: files });
const old = await makeBoundNotePoseidon(1_000_000n, USDC);
const tree = new IncrementalMerkleTreePoseidon();
const path = await tree.path(await tree.insert(old.commitmentField));
const asked = [];
// router.escrowFor stands in: one address per key, the exit key part of it when named
const escrowOf = (k) => {
  const types = [{ type: "bytes32" }, { type: "address" }, { type: "uint256" }, { type: "bytes32" }, { type: "uint256" }];
  const vals = [k.nullifier, k.asset, k.amountIn, k.commitment, k.amountOut];
  const h = k.exitKey ? keccak256(encodeAbiParameters([...types, { type: "address" }], [...vals, k.exitKey])) : keccak256(encodeAbiParameters(types, vals));
  return `0x${h.slice(26)}`;
};
const escrowFor = async (k) => { asked.push(k); return escrowOf(k); };
const base = { secretHex: old.secret, amount: 1_000_000n, asset: USDC, path, feeBps: 50, escrowFor, proveUnshield, proveShield, newSecret: 99n };

// v1: no router2, so no exit key anywhere
const v1 = await buildVaultMove({ ...base, router: ROUTER });
eq(Object.keys(asked[0]).sort(), ["amountIn", "amountOut", "asset", "commitment", "nullifier"], "v1 asks escrowFor with the first router's five fields");
eq(v1.exitKey, undefined, "v1 names no exit key");
eq(v1.call.args.length, 2, "v1 migrate takes (spend, deposit)");
ok(!isMoveWithExit(v1.call.args), "isMoveWithExit says no");
const [s1, d1] = v1.call.args;
eq(v1.call.data, encodeFunctionData({ abi: VAULT_MOVE_ROUTER_ABI, functionName: "migrate", args: [s1, d1] }), "v1 calldata is exactly the first router's migrate");
eq(decodeFunctionData({ abi: VAULT_MOVE_ROUTER_ABI, data: v1.call.data }).functionName, "migrate", "and decodes with its ABI");

// v2: router2 named, the exit key comes from the new note's secret
asked.length = 0;
const v2 = await buildVaultMove({ ...base, router: ROUTER2, withExit: true });
const exitKey = moveExitAccount(v2.newNote.secret).address;
eq(v2.exitKey, exitKey, "v2 names the new note's exit key");
eq(exitKey, key99.address, "secret 99's");
eq(asked[0].exitKey, exitKey, "escrowFor is asked with it");
eq(low(v2.escrow), low(escrowOf({ ...asked[0] })), "so the escrow is the one that key makes");
ok(low(v2.escrow) !== low(v1.escrow), "not the v1 escrow");
ok(isMoveWithExit(v2.call.args), "isMoveWithExit says yes");
const dec2 = decodeFunctionData({ abi: VAULT_MOVE_ROUTER2_ABI, data: v2.call.data });
eq(dec2.functionName, "migrate", "a router2 migrate call");
eq(dec2.args.length, 3, "with three arguments");
eq(dec2.args[2], exitKey, "the third is the exit key");
eq(v2.call.to, ROUTER2, "to router2");
ok(v2.call.data.slice(0, 10) !== v1.call.data.slice(0, 10), "migrate(s, d, exitKey) has its own selector");
eq(v2.newNote.commitment, v1.newNote.commitment, "the same new note either way");

// finishing: the same key again, and a wrong one refused
const fin2 = await buildVaultMoveFinish({ router: ROUTER2, nullifier: v2.nullifier, asset: USDC, amountIn: 1_000_000n, fresh: { secretHex: v2.newNote.secret, amount: v2.newNote.amount }, proveShield, exitKey });
const fd = decodeFunctionData({ abi: VAULT_MOVE_ROUTER2_ABI, data: fin2.call.data });
eq([fd.args[0].proof, fd.args[2]], ["0x", exitKey], "a v2 finish names no old-note proof and the same exit key");
const fin1 = await buildVaultMoveFinish({ router: ROUTER, nullifier: v1.nullifier, asset: USDC, amountIn: 1_000_000n, fresh: { secretHex: v1.newNote.secret, amount: v1.newNote.amount }, proveShield });
eq(fin1.call.args.length, 2, "a v1 finish stays (spend, deposit)");
await assert.rejects(
  buildVaultMoveFinish({ router: ROUTER2, nullifier: v2.nullifier, asset: USDC, amountIn: 1_000_000n, fresh: { secretHex: v2.newNote.secret, amount: v2.newNote.amount }, proveShield, exitKey: WALLET }),
  /exit key/
); n++;

// --- the exit
const vaults = { from: OLD, to: NEW };
const key = { nullifier: v2.nullifier, asset: USDC, amountIn: 1_000_000n, commitment: v2.newNote.commitment, amountOut: v2.newNote.amount, exitKey };
const TX = "0x" + "cd".repeat(32);
const ex = await buildVaultMoveExit({ chainId: 8453, router: ROUTER2, vaults, key, secretHex: v2.newNote.secret, recipient: WALLET, escrowFor, unshieldTx: TX });
eq(low(ex.escrow), low(v2.escrow), "the exit names the move's own escrow");
const de = decodeFunctionData({ abi: VAULT_MOVE_ROUTER2_ABI, data: ex.call.data });
eq(de.functionName, "exit", "an exit call");
eq([de.args[0].nullifier, de.args[0].exitKey, de.args[1]], [v2.nullifier, exitKey, WALLET], "with the move's key and the recipient");
eq(ex.call.to, ROUTER2, "to router2");
eq(await recoverAddress({ hash: moveExitDigest(8453, ROUTER2, ex.escrow, WALLET), signature: ex.signature }), exitKey, "signed by the exit key for exactly this escrow and recipient");
eq((ex.signature.length - 2) / 2, 65, "65 bytes");
eq([ex.relay.chainId, ex.relay.router, ex.relay.to, ex.relay.unshieldTx], [8453, ROUTER2, WALLET, TX], "the relay gets what it checks");
// a key from an older record, without exitKey, gets it from the secret
const ex2 = await buildVaultMoveExit({ chainId: 8453, router: ROUTER2, vaults, key: { ...key, exitKey: undefined }, secretHex: v2.newNote.secret, recipient: WALLET, escrowFor });
eq(ex2.key.exitKey, exitKey, "the exit key comes from the secret when the record has none");

const forbidden = [
  [zeroAddress, "the zero address"],
  [v2.escrow, "the escrow"],
  [ROUTER2, "the router"],
  [OLD, "the old vault"],
  [NEW, "the new vault"],
  [USDC, "the asset"],
  [PROOF_STAGE_ADDRESS, "GloamProofStage"],
];
for (const [to, what] of forbidden) {
  ok(moveExitRecipientProblem(to, { escrow: v2.escrow, router: ROUTER2, from: OLD, to: NEW, asset: USDC }), `moveExitRecipientProblem refuses ${what}`);
  await assert.rejects(buildVaultMoveExit({ chainId: 8453, router: ROUTER2, vaults, key, secretHex: v2.newNote.secret, recipient: to, escrowFor }), /can't go to that address|not a wallet|zero address|Cash out to a wallet|GloamProofStage|stage/i, `buildVaultMoveExit refuses ${what}`); n++;
}
ok(moveExitRecipientProblem(low(v2.escrow), { escrow: v2.escrow.toUpperCase().replace("0X", "0x"), router: ROUTER2, from: OLD, to: NEW, asset: USDC }), "in any case");
ok(moveExitRecipientProblem("0x12", { router: ROUTER2, from: OLD, to: NEW, asset: USDC }), "not an address");
eq(moveExitRecipientProblem(WALLET, { escrow: v2.escrow, router: ROUTER2, from: OLD, to: NEW, asset: USDC }), null, "a wallet is fine");
await assert.rejects(buildVaultMoveExit({ chainId: 8453, router: ROUTER2, vaults, key, secretHex: v2.newNote.secret, recipient: "0x12", escrowFor }), /wallet address/); n++;
await assert.rejects(buildVaultMoveExit({ chainId: 8453, router: ROUTER2, vaults, key, secretHex: fieldToHex(100n), recipient: WALLET, escrowFor }), /exit key/); n++;
await assert.rejects(
  buildVaultMoveExit({ chainId: 8453, router: ROUTER2, vaults, key: { ...key, exitKey: undefined, amountOut: key.amountOut - 1n }, secretHex: v2.newNote.secret, recipient: WALLET, escrowFor }),
  /doesn't belong to this move/
); n++;
await assert.rejects(
  buildVaultMoveExit({ chainId: 8453, router: ROUTER2, vaults, key, secretHex: v2.newNote.secret, recipient: WALLET, escrowFor: async () => zeroAddress }),
  /where this move pays/
); n++;

// --- reading the escrow
{
  const state = { spent: true, code: "0x", held: v2.newNote.amount };
  const client = {
    readContract: async ({ functionName, args }) => {
      if (functionName === "escrowFor") return escrowOf({ nullifier: args[0], asset: args[1], amountIn: args[2], commitment: args[3], amountOut: args[4], exitKey: args[5] });
      if (functionName === "isSpent") return state.spent;
      if (functionName === "balanceOf") return state.held;
      throw new Error(functionName);
    },
    getCode: async () => state.code,
    getBalance: async () => 0n,
  };
  const read = () => readMoveEscrow(client, { router: ROUTER2, oldVault: OLD, key });
  let r = await read();
  eq([low(r.escrow), r.spent, r.opened, r.held, r.exitable, r.finishable], [low(v2.escrow), true, false, v2.newNote.amount, true, true], "spent, unopened, funded: exitable and finishable");
  state.held = 1n;
  r = await read();
  eq([r.exitable, r.finishable], [true, false], "short of the new note: exitable, not finishable");
  state.code = "0xfe";
  r = await read();
  eq([r.opened, r.exitable], [true, false], "opened: nothing to exit");
  state.code = "0x";
  state.spent = false;
  r = await read();
  eq(r.exitable, false, "old note not spent: nothing to exit");
  state.spent = true;
  state.held = 0n;
  r = await read();
  eq(r.exitable, false, "empty escrow: nothing to exit");
}

// --- finding what paid the escrow
{
  const calls = [];
  const client = {
    getBlockNumber: async () => 25_000n,
    getLogs: async (q) => {
      calls.push(q);
      return q.fromBlock <= 21_000n && q.toBlock >= 21_000n ? [{ transactionHash: TX }] : [];
    },
  };
  const hit = await findMoveUnshieldTx(client, { oldVault: OLD, nullifier: v2.nullifier, asset: USDC, escrow: v2.escrow, fromBlock: 1n });
  eq(hit, TX, "the unshield that paid the escrow");
  eq([calls[0].address, calls[0].args.nullifier, calls[0].args.to], [OLD, v2.nullifier, v2.escrow], "asked of the old vault, for this note and escrow");
  eq(calls.length, 3, "in steps, stopping at the hit");
  eq(await findMoveUnshieldTx({ getBlockNumber: async () => 5n, getLogs: async () => [] }, { oldVault: OLD, nullifier: v2.nullifier, asset: USDC, escrow: v2.escrow, fromBlock: 1n }), null, "none when nothing paid it");
}

// --- the relay
{
  let sent = null;
  const fakeFetch = async (_url, init) => {
    const gz = init.headers["Content-Encoding"] === "gzip";
    sent = JSON.parse(gz ? gunzipSync(init.body).toString("utf8") : init.body);
    return new Response(JSON.stringify({ ok: true, hash: "0x" + "ab".repeat(32) }), { status: 200 });
  };
  await relayVaultMove(8453, v1.call, { url: "http://relay.test", fetch: fakeFetch });
  eq(
    Object.keys(sent).sort(),
    ["action", "amount", "asset", "chainId", "newAmount", "newCommitment", "nullifier", "root", "shieldProof", "unshieldProof"],
    "a v1 move posts the same fields as before, no router or exit key"
  );
  await relayVaultMove(8453, v2.call, { url: "http://relay.test", fetch: fakeFetch });
  eq([sent.action, sent.router, sent.exitKey], ["move", ROUTER2, exitKey], "a v2 move adds its router and exit key");
  await relayVaultMoveExit(ex.relay, { url: "http://relay.test", fetch: fakeFetch });
  eq(
    [sent.action, sent.chainId, sent.router, sent.to, sent.signature, sent.unshieldTx, sent.key.exitKey, sent.key.amountIn],
    ["moveExit", 8453, ROUTER2, WALLET, ex.signature, TX, exitKey, "1000000"],
    "an exit posts action moveExit with the key, the recipient, the signature and the unshield"
  );
  await assert.rejects(relayVaultMoveExit(ex2.relay, { url: "http://relay.test", fetch: fakeFetch }), /paid this move's escrow/); n++;
}

// --- cash outs refuse router2 once it is filled in
PQ_VAULTS[8453] = { pool: NEW, deployBlock: 123, router: ROUTER, router2: ROUTER2 };
ok(cashOutTargetProblem(ROUTER2, { chainId: 8453, pool: OLD }), "a cash out to router2 is refused");
ok(cashOutTargetProblem(ROUTER, { chainId: 8453, pool: OLD }), "and still to the first router");
PQ_VAULTS[8453] = { pool: "0xecba273cbece6b3b26d8f5c95c52a9685fab45c6", deployBlock: 67978015, router: "0x1600413156a35989233cdfd22a5cf31444f3ad46", router2: null };

console.log(`vaultMove.selftest: ${n} checks passed`);
