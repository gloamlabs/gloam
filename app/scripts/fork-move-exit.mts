/**
 * The move router with an exit (GloamVaultMigrate2), end to end on a local anvil fork of Base,
 * between the LIVE old vault and the LIVE post-quantum vault, with REAL proofs: Groth16 for the
 * old note's unshield (the ceremony-final zkey, checked by the old vault's real verifier) and a
 * hash-based shield proof for the new note (checked by the post-quantum vault's real verifier).
 * The router goes in the way its deploy script sends it, through the CREATE2 factory.
 *
 *  1. A move through the new router lands: SDK buildVaultMove with its exit key, sent by the
 *     relay's own code (relayMove with exitKey), the new note in the post-quantum vault.
 *  2. A stuck move: the old note's unshield sent alone by a stranger, the new note asking for
 *     more than arrives, so it can't land. The SDK reads it as exitable and not finishable and
 *     finds the unshield. Refused: every address the router refuses (by the SDK and on chain), a
 *     signature for another address. The relay (relayMoveExit) refuses no or another unshield
 *     transaction, a vault as the address and a bad signature, then sends the exit; the address
 *     gets everything the escrow held, and the escrow is closed.
 *  3. Another stuck move, taken out from a plain wallet (buildVaultMoveExit's call).
 *
 * Everything stays on the fork: nothing is broadcast, and the only keys are throwaways made here.
 * anvil impersonates the accounts it needs (a depositor, a stranger).
 *
 * Run from app/ after a plain `forge build` in contracts/:
 *   ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/fork-move-exit.mts
 */
import "./browser-shim.mts";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import * as snarkjs from "snarkjs";
import { createPublicClient, decodeErrorResult, encodeFunctionData, formatUnits, http, keccak256, parseAbi, parseUnits, toHex, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import {
  PROOF_STAGE_ADDRESS,
  VAULT_MOVE_ROUTER2_ABI,
  buildPoseidonUnshieldWitness,
  buildVaultMove,
  buildVaultMoveExit,
  fieldToBytes32,
  findMoveUnshieldTx,
  makeBoundNotePoseidon,
  moveExitAccount,
  moveExitDigest,
  packGroth16Proof,
  pqProver,
  readMoveEscrow,
  type Groth16Proof,
  type MoveExitKey,
} from "@gloamtrade/sdk";

const CHAIN = 8453;
const FORK = process.env.FORK_URL ?? "https://gateway.tenderly.co/public/base";
const PORT = 8781;
const NATIVE: Address = "0x0000000000000000000000000000000000000000";
const DEPOSITOR: Address = "0x00000000000000000000000000000000de90517e";
const STRANGER: Address = "0x000000000000000000000000000000000000dEaD";
const EXIT_TO: Address = "0x00000000000000000000000000000000e4170001";
const WALLET_TO: Address = "0x00000000000000000000000000000000e4170002";
const FACTORY: Address = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
const TREE_SLOT = 4n; // nextIndex 4, currentRoot 5, filledSubtrees 6.., zeros 26.. (as fork-router-v3)
const AMOUNT = parseUnits("0.01", 18);

const plan = JSON.parse(readFileSync(new URL("../../contracts/deployments/pq-plan.json", import.meta.url), "utf8"));
const wiring = plan.networks["base-mainnet"] as { oldVault: Address; pqVault: Address; pqRouter: Address; pqDeployBlock: number };
const OLD = wiring.oldVault;
const NEW = wiring.pqVault;
const ROUTER = wiring.pqRouter;

// The router's address, from the deploy script (its factory salt and the plan's wiring).
const forge = (sig: string) => {
  const out = execFileSync(`${homedir()}/.foundry/bin/forge`, ["script", "script/DeployVaultMigrate2.s.sol:DeployVaultMigrate2", "--sig", sig, String(CHAIN), "--json"], {
    cwd: new URL("../../contracts", import.meta.url).pathname,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, FOUNDRY_DISABLE_NIGHTLY_WARNING: "1" },
  });
  return (Object.values(JSON.parse(out.split("\n").filter((l) => l.startsWith("{")).pop()!).returns)[0] as { value: string }).value;
};
const initCode = forge("initCode(uint256)") as Hex;
const ROUTER2 = forge("predicted(uint256)") as Address;

// The relay's code, pointed at this fork, with a throwaway key that exists only here, and the
// development table naming the router with an exit on Base (nothing in the shipped tables does).
process.env[`GLOAM_RPC_URL_${CHAIN}`] = `http://127.0.0.1:${PORT}`;
process.env.GLOAM_RELAYER_PRIVATE_KEY = generatePrivateKey();
process.env.NEXT_PUBLIC_PQ_VAULTS = "1";
process.env.NEXT_PUBLIC_PQ_VAULTS_DEV = JSON.stringify({ [CHAIN]: { pool: NEW, deployBlock: wiring.pqDeployBlock, router: ROUTER, router2: ROUTER2 } });
delete process.env.UPSTASH_REDIS_REST_URL;
delete process.env.UPSTASH_REDIS_REST_TOKEN;
delete process.env.CHAINALYSIS_API_KEY;
process.env.SCREENING_CHAINALYSIS_ORACLE = "0";
// anvil's gas price is not Base's: a whole ETH an hour so the relay's hourly cap never decides a check here
process.env[`GLOAM_RELAY_HOURLY_SPEND_${CHAIN}`] = "1";

// Every JSON-RPC call this process makes goes to the fork, whatever RPC the code picked (the relay's
// transport keeps the chain's public RPCs behind GLOAM_RPC_URL_<chainId> for reads anvil does not
// answer, such as eth_fillTransaction), and nothing else leaves this machine.
const FORK_RPC = `http://127.0.0.1:${PORT}`;
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (u.hostname === "127.0.0.1" || u.hostname === "localhost") return realFetch(input, init);
  const body = typeof init?.body === "string" ? init.body : "";
  if (/"jsonrpc"/.test(body)) return realFetch(FORK_RPC, { ...init, headers: { "Content-Type": "application/json" } });
  throw new Error(`fork-move-exit: refused a request to ${u.host}`);
}) as typeof fetch;

const anvil = spawn(`${homedir()}/.foundry/bin/anvil`, ["--fork-url", FORK, "--port", String(PORT), "--silent"], { stdio: "ignore" });
process.on("exit", () => anvil.kill("SIGTERM"));
const client = createPublicClient({ transport: http(`http://127.0.0.1:${PORT}`, { timeout: 120_000 }) });
const raw = (method: string, params: unknown[] = []) => client.request({ method: method as never, params: params as never }) as Promise<unknown>;
for (let i = 0; ; i++) {
  try {
    await client.getChainId();
    break;
  } catch (e) {
    if (i > 90) throw e;
    await new Promise((r) => setTimeout(r, 1000));
  }
}

const vaultAbi = parseAbi([
  "function shieldBound(address asset, uint256 amount, bytes32 commitment, bytes proof) payable",
  "function unshield(bytes proof, bytes32 root, bytes32 nullifier, address asset, address to, uint256 amount)",
  "function commitmentSeen(bytes32) view returns (bool)",
  "function isSpent(bytes32) view returns (bool)",
  "function currentRoot() view returns (bytes32)",
  "function withdrawFeeBps() view returns (uint16)",
]);
const failures: string[] = [];
const check = (ok: boolean, what: string) => {
  if (!ok) failures.push(what);
  return ok ? "ok" : `FAIL (${what})`;
};
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const eth = (v: bigint) => `${formatUnits(v, 18)} ETH`;

async function tx(from: Address, to: Address, data: Hex, value = 0n, gas = 12_000_000n) {
  const hash = (await raw("eth_sendTransaction", [{ from, to, data, value: toHex(value), gas: toHex(gas) }])) as Hex;
  await raw("evm_mine").catch(() => {});
  return client.waitForTransactionReceipt({ hash });
}
/** A dry run of a call: the error's name when it reverts, null when it would go through. */
async function revertOf(from: Address, to: Address, data: Hex): Promise<string | null> {
  try {
    await client.call({ account: from, to, data });
    return null;
  } catch (e) {
    const d = (e as { walk?: (f: (x: unknown) => boolean) => { data?: Hex } | null }).walk?.((x) => typeof (x as { data?: unknown }).data === "string")?.data;
    if (!d) return "reverted";
    try {
      return decodeErrorResult({ abi: VAULT_MOVE_ROUTER2_ABI, data: d }).errorName;
    } catch {
      return `reverted ${d.slice(0, 10)}`;
    }
  }
}

async function prove(name: "shield" | "unshield", input: Record<string, unknown>) {
  const { proof, publicSignals } = await snarkjs.groth16.fullProve(input as never, `public/circuits/${name}.wasm`, `public/circuits/final/${name}_final.zkey`);
  const vkey = JSON.parse(readFileSync(`public/circuits/final/${name}_vkey.json`, "utf8"));
  if (!(await snarkjs.groth16.verify(vkey, publicSignals, proof))) throw new Error(`${name} proof failed locally`);
  return packGroth16Proof(proof as Groth16Proof);
}

/** The path of the leaf about to go in, from the old vault's own storage. */
async function nextLeafPath() {
  const slot = (i: bigint) => client.getStorageAt({ address: OLD, slot: toHex(i, { size: 32 }) }).then((v) => BigInt(v ?? 0));
  const index = await slot(TREE_SLOT);
  const elements: bigint[] = [];
  const indices: number[] = [];
  let at = index;
  for (let i = 0n; i < 20n; i++) {
    const odd = at % 2n === 1n;
    indices.push(odd ? 1 : 0);
    elements.push(await slot(odd ? TREE_SLOT + 2n + i : TREE_SLOT + 22n + i));
    at /= 2n;
  }
  return { index, elements, indices };
}

/** A real note in the live old vault: a real shield proof, a real deposit. */
async function realNote(amount: bigint) {
  const note = await makeBoundNotePoseidon(amount, NATIVE);
  const proof = await prove("shield", { commitment: BigInt(note.commitment).toString(), amount: amount.toString(), asset: "0", secret: BigInt(note.secret).toString() });
  const at = await nextLeafPath();
  await raw("anvil_setBalance", [DEPOSITOR, toHex(amount + parseUnits("1", 18))]);
  const r = await tx(DEPOSITOR, OLD, encodeFunctionData({ abi: vaultAbi, functionName: "shieldBound", args: [NATIVE, amount, note.commitment as Hex, proof] }), amount);
  if (r.status !== "success") throw new Error("deposit into the old vault reverted");
  const root = BigInt(await client.readContract({ address: OLD, abi: vaultAbi, functionName: "currentRoot" }));
  return { note, path: { leafIndex: Number(at.index), leaf: note.commitmentField, pathElements: at.elements, pathIndices: at.indices, root } };
}

const escrowFor = (k: { nullifier: Hex; asset: Address; amountIn: bigint; commitment: Hex; amountOut: bigint; exitKey?: Address }) =>
  client.readContract({ address: ROUTER2, abi: VAULT_MOVE_ROUTER2_ABI, functionName: "escrowFor", args: [k.nullifier, k.asset, k.amountIn, k.commitment, k.amountOut, k.exitKey!] }) as Promise<Address>;

/** A stuck move: the old note spent to the move's escrow by a stranger, a new note that asks for more than arrives. */
async function stuckMove(arrival: bigint) {
  const { note, path } = await realNote(AMOUNT);
  const fresh = await makeBoundNotePoseidon(arrival + 1n, NATIVE);
  const exitKey = moveExitAccount(fresh.secret as Hex).address;
  const nullifier = note.nullifier as Hex;
  const key: MoveExitKey = { nullifier, asset: NATIVE, amountIn: AMOUNT, commitment: fresh.commitment as Hex, amountOut: arrival + 1n, exitKey };
  const escrow = await escrowFor(key);
  const wt = await buildPoseidonUnshieldWitness({ secretHex: note.secret as Hex, amount: AMOUNT, asset: NATIVE, to: escrow, path });
  if (!wt.checks.commitmentMatches || !same(fieldToBytes32(wt.publicInputs.nullifier), nullifier)) throw new Error("the witness does not open the note");
  const proof = await prove("unshield", wt.circomInput);
  const fromBlock = await client.getBlockNumber();
  const alone = await tx(STRANGER, OLD, encodeFunctionData({ abi: vaultAbi, functionName: "unshield", args: [proof, fieldToBytes32(wt.publicInputs.root), nullifier, NATIVE, escrow, AMOUNT] }));
  if (alone.status !== "success") throw new Error("the stranger's unshield reverted");
  return { fresh, key, escrow, fromBlock, unshieldTx: alone.transactionHash };
}

// ── the fork ──────────────────────────────────────────────────────────────────
await raw("evm_mine");
for (const a of [DEPOSITOR, STRANGER]) {
  await raw("anvil_impersonateAccount", [a]);
  await raw("anvil_setBalance", [a, toHex(parseUnits("100", 18))]);
}
const feeBps = Number(await client.readContract({ address: OLD, abi: vaultAbi, functionName: "withdrawFeeBps" }));
console.log(`Base fork at block ${await client.getBlockNumber()}: old vault ${OLD} (fee ${feeBps} bps), post-quantum vault ${NEW}`);

const deploy = await tx(STRANGER, FACTORY, `${keccak256(toHex("gloam.vault-migrate.v2"))}${initCode.slice(2)}` as Hex);
const code = await client.getCode({ address: ROUTER2 });
console.log(`router with an exit through the factory: ${check(deploy.status === "success" && Boolean(code && code.length > 2), "router deployed at its predicted address")} at ${ROUTER2}, gas ${deploy.gasUsed}`);
const [from, to] = await Promise.all([
  client.readContract({ address: ROUTER2, abi: VAULT_MOVE_ROUTER2_ABI, functionName: "from" }),
  client.readContract({ address: ROUTER2, abi: VAULT_MOVE_ROUTER2_ABI, functionName: "to" }),
]);
console.log(`  between the live vaults: ${check(same(from as string, OLD) && same(to as string, NEW), "router wired to the old and post-quantum vaults")}`);
const arrival = (await client.readContract({ address: ROUTER2, abi: VAULT_MOVE_ROUTER2_ABI, functionName: "arrivalFor", args: [AMOUNT] })) as bigint;

const { getNetwork } = await import("../src/lib/networks");
const { RelayError, relayMove, relayMoveExit, relayerAccount } = await import("../src/lib/relay/server");
const net = getNetwork("base-mainnet");
console.log(`the app's Base: ${check(same(net.pool!, NEW) && same(net.moveRouter2 ?? "", ROUTER2), "app reads the router with an exit from the development table")}`);
await raw("anvil_setBalance", [relayerAccount()!.address, toHex(parseUnits("10", 18))]);
const codeOf = (p: Promise<unknown>) => p.then(() => "sent", (e) => (e instanceof RelayError ? e.code : String(e)));

// 1. A move through the router with an exit lands, sent by the relay's code.
{
  console.log("\n1. a move through the router with an exit, by the relay");
  // the app's own post-quantum prover, its pinned files read from public/ (nothing fetched)
  const { fetchPinned, pqFilesFor } = await import("../src/lib/pq/artifacts");
  const { loadPqBackend } = await import("../src/lib/pq/backend");
  const local = (async (input: string | URL | Request) =>
    new Response(readFileSync(new URL(`../public${new URL(String(input)).pathname}`, import.meta.url)), { status: 200 })) as typeof fetch;
  const f = pqFilesFor("shield", "http://gloam.local/circuits");
  const [blob, wasm, proverWasm] = await Promise.all([fetchPinned(f.blob.url, f.blob.sha256, local), fetchPinned(f.wasm.url, f.wasm.sha256, local), fetchPinned(f.prover.url, f.prover.sha256, local)]);
  const proveShield = pqProver({ backend: await loadPqBackend(proverWasm), circuit: "shield", load: async () => ({ blob, wasm }) });
  const { note, path } = await realNote(AMOUNT);
  const mv = await buildVaultMove({
    router: ROUTER2,
    secretHex: note.secret as Hex,
    amount: AMOUNT,
    asset: NATIVE,
    path,
    feeBps,
    escrowFor,
    proveUnshield: async (input) => ({ proofBytes: await prove("unshield", input as Record<string, unknown>) }),
    proveShield,
    withExit: true,
  });
  const [s, d, exitKey] = mv.call.args as unknown as readonly [{ proof: Hex; root: Hex; nullifier: Hex; asset: Address; amount: bigint }, { proof: Hex; commitment: Hex; amount: bigint }, Address];
  console.log(`  exit key from the new note's secret: ${check(same(exitKey, moveExitAccount(mv.newNote.secret).address), "exit key derived from the new note")}`);
  const hash = await relayMove(net, {
    unshieldProof: s.proof, root: s.root, nullifier: s.nullifier, asset: s.asset, amount: s.amount.toString(),
    newCommitment: d.commitment, newAmount: d.amount.toString(), shieldProof: d.proof, router: ROUTER2, exitKey,
  });
  const r = await client.waitForTransactionReceipt({ hash });
  const landed = await client.readContract({ address: NEW, abi: vaultAbi, functionName: "commitmentSeen", args: [d.commitment] });
  const escrow = await escrowFor({ nullifier: s.nullifier, asset: NATIVE, amountIn: AMOUNT, commitment: d.commitment, amountOut: d.amount, exitKey });
  console.log(`  landed: ${check(r.status === "success" && landed, "a v2 move lands in the post-quantum vault")}, gas ${r.gasUsed}`);
  console.log(`  old note spent, escrow closed: ${check((await client.readContract({ address: OLD, abi: vaultAbi, functionName: "isSpent", args: [s.nullifier] })) && Boolean(await client.getCode({ address: escrow })), "old note spent and escrow opened")}`);
}

// 2. A stuck move, taken out by the relay.
{
  console.log("\n2. a stuck move, taken out by the relay");
  const m = await stuckMove(arrival);
  const state = await readMoveEscrow(client as never, { router: ROUTER2, oldVault: OLD, key: m.key });
  console.log(`  waiting at the escrow: ${eth(state.held)}: ${check(state.held === arrival && state.exitable && !state.finishable, "exitable, not finishable")}`);
  const found = await findMoveUnshieldTx(client as never, { oldVault: OLD, nullifier: m.key.nullifier, asset: NATIVE, escrow: m.escrow, fromBlock: m.fromBlock });
  console.log(`  its unshield found on the old vault: ${check(found === m.unshieldTx, "findMoveUnshieldTx finds the stranger's unshield")}`);
  const build = (recipient: Address, unshieldTx?: Hex) =>
    buildVaultMoveExit({ chainId: CHAIN, router: ROUTER2, vaults: { from: OLD, to: NEW }, key: m.key, secretHex: m.fresh.secret as Hex, recipient, escrowFor, unshieldTx });
  let refused = 0;
  for (const bad of [ROUTER2, m.escrow, OLD, NEW, ROUTER, PROOF_STAGE_ADDRESS as Address]) refused += await build(bad).then(() => 0, () => 1);
  console.log(`  the SDK refuses the router, the escrow, both vaults, the first router and GloamProofStage: ${check(refused === 6, "SDK refuses every forbidden recipient")}`);
  // on chain: a signature for one address used for another, and the router as the address (signed by the exit key)
  const exit = await build(EXIT_TO, m.unshieldTx);
  const swapped = await revertOf(STRANGER, ROUTER2, encodeFunctionData({ abi: VAULT_MOVE_ROUTER2_ABI, functionName: "exit", args: [m.key, WALLET_TO, exit.signature] }));
  console.log(`  a signature for another address: ${check(swapped !== null, "router refuses a signature for another address")} (${swapped})`);
  const signer = moveExitAccount(m.fresh.secret as Hex);
  for (const bad of [ROUTER2, NEW, OLD, m.escrow]) {
    const sig = await signer.sign({ hash: moveExitDigest(CHAIN, ROUTER2, m.escrow, bad) });
    const why = await revertOf(STRANGER, ROUTER2, encodeFunctionData({ abi: VAULT_MOVE_ROUTER2_ABI, functionName: "exit", args: [m.key, bad, sig] }));
    console.log(`  the router refuses ${bad} as the address: ${check(why !== null, `router refuses ${bad}`)} (${why})`);
  }
  const body = { router: ROUTER2, key: { ...m.key, amountIn: m.key.amountIn.toString(), amountOut: m.key.amountOut.toString() }, to: EXIT_TO, signature: exit.signature };
  const none = await codeOf(relayMoveExit(net, body));
  console.log(`  the relay with no unshield named: ${check(none === "unshield_tx", "relay refuses with no unshield")} (${none})`);
  const other = await codeOf(relayMoveExit(net, { ...body, unshieldTx: deploy.transactionHash }));
  console.log(`  the relay with another transaction: ${check(other === "unshield_tx", "relay refuses another transaction")} (${other})`);
  const vault = await codeOf(relayMoveExit(net, { ...body, to: NEW, unshieldTx: m.unshieldTx }));
  console.log(`  the relay with a vault as the address: ${check(vault === "vault_recipient", "relay refuses a vault")} (${vault})`);
  const forged = await codeOf(relayMoveExit(net, { ...body, signature: await privateKeyToAccount(generatePrivateKey()).sign({ hash: moveExitDigest(CHAIN, ROUTER2, m.escrow, EXIT_TO) }), unshieldTx: m.unshieldTx }));
  console.log(`  the relay with another key's signature: ${check(forged === "bad_request", "relay refuses another key's signature")} (${forged})`);
  const before = await client.getBalance({ address: EXIT_TO });
  const hash = await relayMoveExit(net, { ...body, unshieldTx: m.unshieldTx });
  const r = await client.waitForTransactionReceipt({ hash });
  const got = (await client.getBalance({ address: EXIT_TO })) - before;
  console.log(`  sent by the relay: ${check(r.status === "success" && got === arrival, "the address gets everything the escrow held")}, ${eth(got)} to ${EXIT_TO}, gas ${r.gasUsed}`);
  const after = await readMoveEscrow(client as never, { router: ROUTER2, oldVault: OLD, key: m.key });
  console.log(`  escrow closed: ${check(after.opened && !after.exitable, "escrow opened after the exit")}`);
  // the first send's lock on the escrow (in_flight) while the relay still watches it, then the closed escrow (nothing_waiting)
  const sentBefore = await client.getTransactionCount({ address: relayerAccount()!.address });
  const again = await codeOf(relayMoveExit(net, { ...body, unshieldTx: m.unshieldTx }));
  const sentAfter = await client.getTransactionCount({ address: relayerAccount()!.address });
  console.log(`  again: ${check((again === "in_flight" || again === "nothing_waiting") && sentAfter === sentBefore, "a second exit is refused before it is sent")} (${again})`);
}

// 3. Another stuck move, taken out from a plain wallet.
{
  console.log("\n3. a stuck move, taken out from a wallet");
  const m = await stuckMove(arrival);
  const exit = await buildVaultMoveExit({ chainId: CHAIN, router: ROUTER2, vaults: { from: OLD, to: NEW }, key: m.key, secretHex: m.fresh.secret as Hex, recipient: WALLET_TO, escrowFor });
  const before = await client.getBalance({ address: WALLET_TO });
  const r = await tx(STRANGER, exit.call.to, exit.call.data, 0n, 1_000_000n);
  const got = (await client.getBalance({ address: WALLET_TO })) - before;
  console.log(`  sent from a wallet: ${check(r.status === "success" && got === arrival, "a wallet exit pays the address")}, ${eth(got)}, gas ${r.gasUsed}`);
}

console.log(failures.length ? `\nFAILED:\n  ${failures.join("\n  ")}` : "\nALL CHECKS PASSED (a local fork of Base, nothing broadcast, throwaway keys only)");
process.exit(failures.length ? 1 : 0);
