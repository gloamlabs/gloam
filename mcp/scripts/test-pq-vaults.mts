/**
 * Post-quantum vaults in the MCP: the network switch, the provers it picks, the
 * old vault's notes, and gloam_move_to_new_vault, over an in-memory MCP client.
 *
 *   pnpm --filter @gloamtrade/mcp test
 *
 * No chain: a mock old vault, new vault and move router follow the contracts'
 * rules (a spent nullifier stays spent, the unshield pays the move's escrow, the
 * router skips the unshield of a spent note and opens a waiting escrow). Proofs
 * are stubbed, except where a test says the prover is real: pq-core's wasm and
 * circuit blobs, pinned in the SDK, read from a cache dir filled from the app's
 * copies (nothing is fetched). The SDK's PQ_VAULTS is filled in here, before the server loads,
 * for Robinhood Chain testnet (46630), Tempo testnet without a router (42431)
 * and Robinhood Chain mainnet (4663).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { encodeAbiParameters, formatUnits, keccak256, type Address, type Hex } from "viem";
import {
  GLOAM_NETWORKS,
  GloamRelayError,
  IncrementalMerkleTreePoseidon,
  NATIVE_ASSET,
  PQ_ARTIFACTS,
  PQ_NOT_READY_MESSAGE,
  PQ_PROOF_MAX_BYTES,
  PQ_VAULTS,
  VAULT_SWAP_PQ_ADDRESS,
  VAULT_SWAP_PQ_LIVE,
  buildPoseidonUnshieldWitness,
  buildTransferWitness,
  fieldToHex,
  cashOutFee,
  hexToField,
  makeBoundNotePoseidon,
  mainnetNetwork,
  swapRouterFor,
  type VaultMove,
} from "@gloamtrade/sdk";
import { openNoteStore, type NewNote } from "../src/noteStore.js";
import type { Signer } from "../src/signer.js";

type Env = Record<string, string | undefined>;

const RH = GLOAM_NETWORKS.robinhood;
const OLD = RH.pool;
const NEW = "0x0000000000000000000000000000000000009001" as Address;
const ROUTER = "0x0000000000000000000000000000000000004007" as Address;
const TEMPO_NEW = "0x0000000000000000000000000000000000007e40" as Address;
const RH_MAIN_NEW = "0x0000000000000000000000000000000000004663" as Address;
const FEE_BPS = 50;

// Fill the SDK table before the server and its networks load.
PQ_VAULTS[RH.chainId] = { pool: NEW, deployBlock: 9_000n, router: ROUTER };
PQ_VAULTS[GLOAM_NETWORKS.tempo.chainId] = { pool: TEMPO_NEW, deployBlock: 1n, router: null };
const RH_MAIN = mainnetNetwork("robinhood");
if (RH_MAIN) PQ_VAULTS[RH_MAIN.chainId] = { pool: RH_MAIN_NEW, deployBlock: 1n, router: ROUTER };

// The real prover's files where the MCP's artifact cache looks, so nothing is fetched.
const ARTIFACTS = mkdtempSync(join(tmpdir(), "gloam-pq-artifacts-"));
const PUBLIC = new URL("../../app/public/circuits/", import.meta.url);
mkdirSync(join(ARTIFACTS, "pq"));
for (const f of ["shield.wasm", "transfer.wasm", "unshield.wasm", PQ_ARTIFACTS.prover.file, "pq/shield.pqc", "pq/transfer.pqc", "pq/unshield.pqc"]) {
  copyFileSync(new URL(f, PUBLIC), join(ARTIFACTS, f));
}
process.env.GLOAM_ARTIFACTS_DIR = ARTIFACTS;
process.env.GLOAM_ARTIFACTS_SOURCE = "http://127.0.0.1:9";

const networks = await import("../src/networks.js");
const { pqCircuitProver, pqNodeBackend } = await import("../src/artifacts.js");
const { createGloamServer } = await import("../src/server.js");
const { authorizeSpend } = await import("../src/spendGuard.js");
type ServerDeps = import("../src/server.js").ServerDeps;

const lc = (h: string) => h.toLowerCase();
const tmp = () => mkdtempSync(join(tmpdir(), "gloam-pq-"));

/** The old vault, the new vault and the router, with the contracts' rules. */
function mockChain() {
  const oldTree = new IncrementalMerkleTreePoseidon();
  const oldIndex = new Map<string, number>();
  const oldSpent = new Set<string>();
  const newSeen = new Set<string>();
  const opened = new Set<string>(); // escrows the router has opened (they have code after)
  const escrowHeld = new Map<string, bigint>();
  const receipts = new Map<string, "success" | "reverted">();
  const sent: { chainId: number; call: VaultMove["call"] }[] = [];
  let n = 0;
  const escrowFor = (nf: Hex, asset: Address, amountIn: bigint, commitment: Hex, amountOut: bigint) =>
    `0x${keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "address" }, { type: "uint256" }, { type: "bytes32" }, { type: "uint256" }],
        [nf, asset, amountIn, commitment, amountOut]
      )
    ).slice(-40)}` as Address;
  const arrival = (amount: bigint) => amount - cashOutFee(amount, FEE_BPS);

  async function addOld(c: Hex) {
    oldIndex.set(lc(c), await oldTree.insert(hexToField(c)));
  }

  /** The router's migrate, all or nothing. */
  function migrate(call: VaultMove["call"]): Hex {
    const hash = `0x${(++n).toString(16).padStart(64, "0")}` as Hex;
    const [s, d] = call.args;
    const escrow = escrowFor(s.nullifier, s.asset, s.amount, d.commitment, d.amount);
    let ok = d.proof.length > 2 && !newSeen.has(lc(d.commitment)) && !opened.has(lc(escrow)) && d.amount === arrival(s.amount);
    if (ok && !oldSpent.has(lc(s.nullifier))) {
      ok = s.proof.length > 2; // the unshield needs its proof
      if (ok) {
        oldSpent.add(lc(s.nullifier));
        escrowHeld.set(lc(escrow), (escrowHeld.get(lc(escrow)) ?? 0n) + d.amount);
      }
    }
    if (ok) ok = (escrowHeld.get(lc(escrow)) ?? 0n) >= d.amount;
    if (ok) {
      escrowHeld.set(lc(escrow), 0n);
      opened.add(lc(escrow));
      newSeen.add(lc(d.commitment));
    }
    receipts.set(hash, ok ? "success" : "reverted");
    return hash;
  }

  /** The old note's unshield sent on its own, to the move's escrow (anyone holding its public proof can). */
  function unshieldAlone(call: VaultMove["call"]) {
    const [s, d] = call.args;
    oldSpent.add(lc(s.nullifier));
    const escrow = escrowFor(s.nullifier, s.asset, s.amount, d.commitment, d.amount);
    escrowHeld.set(lc(escrow), (escrowHeld.get(lc(escrow)) ?? 0n) + d.amount);
  }

  const publicClient = {
    readContract: async ({ address, functionName, args }: { address: Address; functionName: string; args?: readonly unknown[] }) => {
      const a = lc(address);
      if (functionName === "isSpent" && a === lc(OLD)) return oldSpent.has(lc(String(args![0])));
      if (functionName === "isSpent") return false;
      if (functionName === "commitmentSeen" && a === lc(NEW)) return newSeen.has(lc(String(args![0])));
      if (functionName === "commitmentSeen" && a === lc(OLD)) return oldIndex.has(lc(String(args![0])));
      if (functionName === "arrivalFor" && a === lc(ROUTER)) return arrival(args![0] as bigint);
      if (functionName === "escrowFor" && a === lc(ROUTER)) {
        const [nf, asset, amountIn, commitment, amountOut] = args as [Hex, Address, bigint, Hex, bigint];
        return escrowFor(nf, asset, amountIn, commitment, amountOut);
      }
      if (functionName === "withdrawFeeBps" && a === lc(OLD)) return BigInt(FEE_BPS);
      throw new Error(`mock: no ${functionName} at ${address}`);
    },
    getCode: async ({ address }: { address: Address }) => (opened.has(lc(address)) ? ("0x60" as Hex) : undefined),
    getBalance: async ({ address }: { address: Address }) => escrowHeld.get(lc(address)) ?? 0n,
    waitForTransactionReceipt: async ({ hash }: { hash: Hex }) => ({ status: receipts.get(hash) ?? "reverted" }),
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => ({ status: receipts.get(hash) ?? "reverted" }),
  };
  const walletClient = {
    writeContract: async ({ address, functionName, args }: { address: Address; functionName: string; args: VaultMove["call"]["args"] }) => {
      assert.equal(lc(address), lc(ROUTER));
      assert.equal(functionName, "migrate");
      const call = { to: ROUTER, data: "0x" as Hex, args };
      sent.push({ chainId: RH.chainId, call });
      return migrate(call);
    },
  };
  const syncTree = async (_client: unknown, params: { pool: Address }) => ({
    pathForCommitment: async (c: Hex) => {
      assert.equal(lc(params.pool), lc(OLD), "a move reads the OLD vault's tree");
      return oldIndex.has(lc(c)) ? oldTree.path(oldIndex.get(lc(c))!) : null;
    },
  });
  return { publicClient, walletClient, syncTree, sent, migrate, addOld, unshieldAlone, oldSpent, newSeen, escrowHeld, arrival };
}
type Chain = ReturnType<typeof mockChain>;

/** Provers that note which vault they proved for. */
function provers() {
  const used: { circuit: string; system: string; pool: string }[] = [];
  const make = (circuit: string) => async (net?: { proofSystem: string; pool: string }) => {
    used.push({ circuit, system: net?.proofSystem ?? "?", pool: net?.pool ?? "?" });
    return async () => ({ proofBytes: (circuit === "shield" ? `0x${"5a".repeat(64)}` : `0x${"a5".repeat(64)}`) as Hex });
  };
  return { used, shieldProver: make("shield"), unshieldProver: make("unshield"), transferProver: make("transfer") };
}

function makeDeps(chain: Chain, env: Env, extra: Partial<ServerDeps> = {}) {
  const p = provers();
  const deps: Partial<ServerDeps> = {
    env,
    signer: (net) =>
      env.GLOAM_AGENT_PRIVATE_KEY
        ? ({ account: { address: "0x0000000000000000000000000000000000000abc" }, network: net, walletClient: chain.walletClient, publicClient: chain.publicClient } as unknown as Signer)
        : null,
    publicClient: () => chain.publicClient as unknown as Signer["publicClient"],
    shieldProver: p.shieldProver as ServerDeps["shieldProver"],
    unshieldProver: p.unshieldProver as ServerDeps["unshieldProver"],
    transferProver: p.transferProver as ServerDeps["transferProver"],
    syncTree: chain.syncTree as unknown as ServerDeps["syncTree"],
    relayMove: async (chainId, call) => {
      chain.sent.push({ chainId, call });
      return chain.migrate(call);
    },
    ...extra,
  };
  return { deps, used: p.used };
}

const seen: string[] = [];
async function connect(deps: Partial<ServerDeps>) {
  const server = createGloamServer(deps);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "gloam-pq-test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const raw = (r.content as { type: string; text: string }[])[0]!.text;
    seen.push(raw);
    return JSON.parse(raw);
  };
}

/** Limits a move passes: ETH on Robinhood Chain testnet, caps well above the old vault's fee on these notes. */
const MOVE_LIMITS: Env = {
  GLOAM_LIMIT_ASSETS: "ETH",
  GLOAM_LIMIT_MAX_PER_PAYMENT: "1",
  GLOAM_LIMIT_MAX_PER_DAY: "1",
  GLOAM_LIMIT_RECIPIENTS: "any",
};
const NO_LIMITS: Env = Object.fromEntries(Object.keys(MOVE_LIMITS).map((k) => [k, undefined]));

function agentEnv(dir: string, over: Env = {}): Env {
  return {
    GLOAM_AGENT_ID: "mover",
    GLOAM_NOTE_KEY: "a1".repeat(32),
    GLOAM_NOTE_STORE: join(dir, "notes.json"),
    GLOAM_SPEND_LOG: join(dir, "log.json"),
    GLOAM_USE_RELAY: "1",
    ...MOVE_LIMITS,
    ...over,
  };
}

type LogEntry = { tool: string; amount: string; amountWei: string; status: string; counts?: boolean; detail?: string; reason?: string; hash?: string };
const spendLog = (env: Env): LogEntry[] => (existsSync(env.GLOAM_SPEND_LOG!) ? JSON.parse(readFileSync(env.GLOAM_SPEND_LOG!, "utf8")).entries : []);

/** A real Poseidon note in the old vault (on the mock chain's tree) and kept in the store. */
async function oldNote(chain: Chain, env: Env, amount: bigint, over: Partial<NewNote> = {}) {
  const b = await makeBoundNotePoseidon(amount, NATIVE_ASSET);
  await chain.addOld(b.commitment);
  return openNoteStore(env).add({
    network: "robinhood",
    chainId: RH.chainId,
    pool: OLD,
    asset: NATIVE_ASSET,
    symbol: "ETH",
    decimals: 18,
    amountWei: amount.toString(),
    secret: b.secret,
    commitment: b.commitment,
    nullifier: b.nullifier,
    status: "unspent",
    origin: "shield",
    createdTx: null,
    ...over,
  });
}

test("the switch: a network with a new vault uses it, keeps the old one, and GLOAM_PQ_VAULTS=0 turns it off", () => {
  const rh = networks.networkByKey("robinhood");
  assert.equal(rh.pool, NEW);
  assert.equal(rh.deployBlock, 9_000n);
  assert.equal(rh.proofSystem, "pq");
  assert.deepEqual(rh.legacyVault, { pool: OLD, deployBlock: RH.deployBlock });
  assert.equal(rh.moveRouter, ROUTER);
  assert.equal(rh.moveRouter2, null, "no move router with an exit: moves go through the first router, as before");

  const old = networks.oldVaultNetwork(rh)!;
  assert.equal(old.pool, OLD);
  assert.equal(old.deployBlock, RH.deployBlock);
  assert.equal(old.proofSystem, "groth16");
  assert.equal(old.legacyVault, null);
  assert.equal(networks.networkForNote({ chainId: RH.chainId, pool: OLD })!.proofSystem, "groth16", "an old-vault note proves Groth16");
  assert.equal(networks.networkForNote({ chainId: RH.chainId, pool: NEW })!.proofSystem, "pq", "a new-vault note proves post-quantum");
  assert.equal(networks.networkForPool(rh, OLD.toUpperCase().replace("0X", "0x")).pool, OLD, "pool match ignores case");
  assert.equal(networks.inOldVault({ chainId: RH.chainId, pool: OLD }), true);
  assert.equal(networks.inOldVault({ chainId: RH.chainId, pool: NEW }), false);

  const tempo = networks.networkByKey("tempo");
  assert.equal(tempo.pool, TEMPO_NEW);
  assert.equal(tempo.moveRouter, null, "a new vault with no router yet");

  assert.equal(networks.pqVaultsOn({}), true, "on by default: follows the SDK table");
  for (const off of ["0", "off", "false", "no", " OFF "]) assert.equal(networks.pqVaultsOn({ GLOAM_PQ_VAULTS: off }), false, off);
  const raw = { ...rh, pool: OLD, deployBlock: RH.deployBlock } as Parameters<typeof networks.withPqVault>[0];
  const kept = networks.withPqVault(raw, { GLOAM_PQ_VAULTS: "0" });
  assert.equal(kept.pool, OLD);
  assert.equal(kept.proofSystem, "groth16");
  assert.equal(kept.legacyVault, null);
  // a network the SDK has no new vault for is as it was (Ethereum Sepolia; every EVM mainnet has moved)
  const base = networks.networkByKey("ethereum");
  assert.equal(base.proofSystem, "groth16");
  assert.equal(base.legacyVault, null);
});

test("Arc is born post-quantum: its one vault proves post-quantum whatever GLOAM_PQ_VAULTS says, with no old vault or router", () => {
  const ARC_POOL = "0xe4AC8ed1B6B0B6a7e74D2182A9B658A771C81210" as Address;
  const rh = networks.networkByKey("robinhood");
  const raw = { ...rh, key: "arc-mainnet", family: "arc", chainId: 5042, pool: ARC_POOL, deployBlock: 40_000_000n } as Parameters<typeof networks.withPqVault>[0];
  for (const env of [{}, { GLOAM_PQ_VAULTS: "0" }, { GLOAM_PQ_VAULTS: "off" }] as Env[]) {
    const arc = networks.withPqVault(raw, env);
    assert.equal(arc.pool, ARC_POOL, "its own vault, never another");
    assert.equal(arc.deployBlock, 40_000_000n);
    assert.equal(arc.proofSystem, "pq", "post-quantum proofs");
    assert.equal(arc.legacyVault, null, "no old vault");
    assert.equal(arc.moveRouter, null, "no move router");
  }
  // When the SDK has Arc's pool, the network the server lists is that vault, post-quantum.
  const listed = networks.MCP_MAINNETS.find((n) => n.chainId === 5042);
  if (listed) {
    assert.equal(listed.proofSystem, "pq");
    assert.equal(listed.legacyVault, null);
    assert.notEqual(BigInt(listed.defaultAsset), 0n, "USDC through its ERC-20, never the native coin");
  }
});

test("Arbitrum One is born post-quantum: its one vault proves post-quantum whatever GLOAM_PQ_VAULTS says, with no old vault or router", () => {
  const ARBITRUM_POOL = "0xe4AC8ed1B6B0B6a7e74D2182A9B658A771C81210" as Address;
  const rh = networks.networkByKey("robinhood");
  const raw = { ...rh, key: "arbitrum-mainnet", family: "arbitrum", chainId: 42161, pool: ARBITRUM_POOL, deployBlock: 534_200_000n } as Parameters<typeof networks.withPqVault>[0];
  for (const env of [{}, { GLOAM_PQ_VAULTS: "0" }, { GLOAM_PQ_VAULTS: "off" }] as Env[]) {
    const arb = networks.withPqVault(raw, env);
    assert.equal(arb.pool, ARBITRUM_POOL, "its own vault, never another");
    assert.equal(arb.deployBlock, 534_200_000n);
    assert.equal(arb.proofSystem, "pq", "post-quantum proofs");
    assert.equal(arb.legacyVault, null, "no old vault");
    assert.equal(arb.moveRouter, null, "no move router");
  }
  // Not offered until the SDK has its pool; once it has, the network the server lists is that vault, post-quantum.
  const listed = networks.MCP_MAINNETS.find((n) => n.chainId === 42161);
  if (listed) {
    assert.equal(listed.key, "arbitrum-mainnet");
    assert.equal(listed.proofSystem, "pq");
    assert.equal(listed.legacyVault, null);
    assert.equal(listed.nativeShield, true, "ETH deposits are on");
  } else {
    assert.ok(!networks.NETWORK_KEYS.includes("arbitrum-mainnet"), "no pool, no arbitrum-mainnet in the tool schemas");
    assert.ok(networks.ALL_NETWORK_KEYS.includes("arbitrum-mainnet"), "but the key is known, so a setting naming it says why");
  }
});

test("the default prover is real: a move's new note carries a hash-based shield proof the wasm verifier accepts", async () => {
  const chain = mockChain();
  const env = agentEnv(tmp());
  const { deps } = makeDeps(chain, env);
  delete deps.shieldProver; // the server's own: pq-core's prover from its pinned files
  const call = await connect(deps);
  await oldNote(chain, env, 10n ** 16n);
  const r = await call("gloam_move_to_new_vault", { network: "robinhood", all: true });
  assert.equal(r.status, "moved", JSON.stringify(r));
  const d = chain.sent[0]!.call.args[1];
  const size = (d.proof.length - 2) / 2;
  assert.ok(size > 10_000 && size <= PQ_PROOF_MAX_BYTES, `a real proof, ${size} bytes`);
  const verifier = pqNodeBackend();
  assert.equal(await verifier.verify("shield", d.proof, [hexToField(d.commitment), d.amount, BigInt(NATIVE_ASSET)]), true);
  assert.equal(await verifier.verify("shield", d.proof, [hexToField(d.commitment), d.amount + 1n, BigInt(NATIVE_ASSET)]), false, "not for another amount");
});

test("the node prover, for real: transfer and unshield on a real note verify, two proofs of one statement differ, and a build without pins refuses", async () => {
  const note = await makeBoundNotePoseidon(5_000_000n, NATIVE_ASSET);
  const tree = new IncrementalMerkleTreePoseidon();
  await tree.insert(9n);
  const path = await tree.path(await tree.insert(hexToField(note.commitment)));
  const secretHex = fieldToHex(hexToField(note.secret));
  const inputs = {
    transfer: (await buildTransferWitness({ secretHex, amountIn: 5_000_000n, amountPay: 2_000_000n, path })).circomInput,
    unshield: (await buildPoseidonUnshieldWitness({ secretHex, amount: 5_000_000n, to: "0x000000000000000000000000000000000000dEaD", path })).circomInput,
  } as const;
  const verifier = pqNodeBackend();
  for (const circuit of ["transfer", "unshield"] as const) {
    const prove = pqCircuitProver(circuit);
    const a = await prove(inputs[circuit]);
    const b = await prove(inputs[circuit]);
    assert.notEqual(a.proofBytes, b.proofBytes, `${circuit}: fresh randomness in each proof`);
    assert.equal(await verifier.verify(circuit, a.proofBytes, a.publicSignals!), true, `${circuit}: verifies`);
    assert.equal(await verifier.verify(circuit, b.proofBytes, b.publicSignals!), true, `${circuit}: so does the second`);
  }
  const pin = PQ_ARTIFACTS.prover.sha256;
  try {
    PQ_ARTIFACTS.prover.sha256 = "";
    assert.throws(() => pqCircuitProver("shield"), new RegExp(PQ_NOT_READY_MESSAGE));
  } finally {
    PQ_ARTIFACTS.prover.sha256 = pin;
  }
});

test("gloam_info names each network's proofs and, on a moved one, its old vault and router", async () => {
  const call = await connect(makeDeps(mockChain(), agentEnv(tmp())).deps);
  const info = await call("gloam_info");
  const rh = info.networks.find((n: { key: string }) => n.key === "robinhood");
  assert.equal(rh.pool, NEW);
  assert.equal(rh.proofs, "post-quantum (hash-based)");
  assert.equal(rh.oldVault, OLD);
  assert.equal(rh.moveRouter, ROUTER);
  assert.equal(rh.moveRouterWithExit, undefined, "no move router with an exit named while there is none");
  assert.ok(info.tools.some((t: string) => t.startsWith("gloam_move_to_new_vault")));
  const plain = info.networks.find((n: { key: string; oldVault?: string }) => n.key === "ethereum"); // Ethereum Sepolia: not moved
  assert.equal(plain.proofs, "Groth16");
  assert.equal(plain.oldVault, undefined);
});

test("move: every old-vault note moves whole to a fresh note in the new vault, the old proving Groth16 and the new post-quantum", async () => {
  const dir = tmp();
  const chain = mockChain();
  const env = agentEnv(dir);
  const { deps, used } = makeDeps(chain, env);
  const call = await connect(deps);
  const a = await oldNote(chain, env, 10n ** 16n);
  const b = await oldNote(chain, env, 3n * 10n ** 15n);
  const empty = await oldNote(chain, env, 0n);

  const listed = await call("gloam_list_notes", {});
  assert.equal(listed.balances.length, 0, "old-vault notes are not the spendable balance");
  assert.equal(listed.oldVault.balances[0].spendable, "0.013");
  assert.ok(listed.notes.every((n: { vault?: string }) => n.vault === "old"));

  const r = await call("gloam_move_to_new_vault", { network: "robinhood", all: true });
  assert.equal(r.status, "moved", JSON.stringify(r));
  assert.equal(r.via, "relay");
  assert.equal(r.oldVaultFee, "0.5% of each note, kept by the old vault");
  const byNote = new Map(r.outcomes.map((o: { note: string }) => [o.note, o]));
  const oa = byNote.get(a.handle) as { status: string; arrives: string; newNote: { handle: string; status: string } };
  assert.equal(oa.status, "moved");
  assert.equal(oa.arrives, "0.00995");
  assert.equal(oa.newNote.status, "unspent");
  assert.equal((byNote.get(b.handle) as { status: string }).status, "moved");
  assert.equal((byNote.get(empty.handle) as { status: string; reason: string }).status, "retired");

  const store = openNoteStore(env);
  assert.equal(store.get(a.handle)!.status, "spent");
  const fresh = store.get(oa.newNote.handle)!;
  assert.equal(lc(fresh.pool), lc(NEW));
  assert.equal(fresh.origin, "move");
  assert.equal(fresh.amountWei, chain.arrival(10n ** 16n).toString());
  assert.notEqual(fresh.secret, a.secret, "a fresh secret");
  assert.equal(fresh.movedFrom!.nullifier, a.nullifier);
  assert.ok(chain.newSeen.has(lc(fresh.commitment)));

  // two moves, each through the first router with both proofs, and no exit key (it has no exit)
  assert.equal(chain.sent.length, 2);
  for (const s of chain.sent) assert.equal(s.call.args.length, 2);
  assert.equal(fresh.movedFrom!.exitKey, undefined);
  assert.equal(fresh.movedFrom!.router, undefined);
  for (const s of chain.sent) assert.equal(s.chainId, RH.chainId);
  assert.ok(used.some((u) => u.circuit === "unshield" && u.system === "groth16" && lc(u.pool) === lc(OLD)), "the old note's unshield is Groth16, for the old vault");
  assert.ok(used.some((u) => u.circuit === "shield" && u.system === "pq" && lc(u.pool) === lc(NEW)), "the new note's shield is post-quantum, for the new vault");

  const after = await call("gloam_list_notes", {});
  assert.equal(after.balances[0].spendable, formatUnits(chain.arrival(10n ** 16n) + chain.arrival(3n * 10n ** 15n), 18));
  assert.equal(after.oldVault, undefined, "nothing left in the old vault");

  const again = await call("gloam_move_to_new_vault", { network: "robinhood", all: true });
  assert.equal(again.status, "nothing_to_move");

  // no secret ever left the server
  for (const n of openNoteStore(env).list()) {
    for (const raw of seen) assert.ok(!raw.toLowerCase().includes(n.secret.slice(2).toLowerCase()), "a tool result leaked a secret");
  }
});

test("move: a refusal leaves the old note spendable and keeps the fresh note it was made for; a retry makes another", async () => {
  const dir = tmp();
  const chain = mockChain();
  const env = agentEnv(dir);
  let refuse = true;
  const { deps } = makeDeps(chain, env, {
    relayMove: async (chainId, call) => {
      if (refuse) throw new GloamRelayError("Invalid proof.", "bad_request");
      chain.sent.push({ chainId, call });
      return chain.migrate(call);
    },
  });
  const call = await connect(deps);
  const a = await oldNote(chain, env, 10n ** 16n);
  const r = await call("gloam_move_to_new_vault", { network: "robinhood", note: a.handle });
  assert.equal(r.status, "not_moved");
  assert.equal(r.outcomes[0].status, "failed");
  assert.equal(r.outcomes[0].reason, "Invalid proof.");
  const store = openNoteStore(env);
  assert.equal(store.get(a.handle)!.status, "unspent");
  assert.equal(store.get(a.handle)!.recheck, true);
  const dead = store.list().filter((n) => n.origin === "move");
  assert.equal(dead.length, 1);
  assert.equal(dead[0]!.status, "dead", "the relay saw its proof: the fresh note is kept, dead");
  const failed = spendLog(env);
  assert.equal(failed.length, 1);
  assert.equal(failed[0]!.tool, "move");
  assert.equal(failed[0]!.status, "failed", "nothing moved, so nothing counts");

  refuse = false;
  const r2 = await call("gloam_move_to_new_vault", { network: "robinhood", note: a.handle });
  assert.equal(r2.status, "moved", JSON.stringify(r2));
  const moves = openNoteStore(env).list().filter((n) => n.origin === "move");
  assert.equal(moves.length, 2);
  assert.notEqual(moves[0]!.secret, moves[1]!.secret);
});

test("move: when the old note's unshield lands on its own, the next call finishes it into the same fresh note", async () => {
  const dir = tmp();
  const chain = mockChain();
  const env = agentEnv(dir);
  let lose = true;
  const { deps } = makeDeps(chain, env, {
    relayMove: async (chainId, call) => {
      chain.sent.push({ chainId, call });
      if (lose) {
        // the old proof goes out on its own and the answer is lost
        chain.unshieldAlone(call);
        throw new GloamRelayError("No answer from the relay: socket hang up", "maybe_sent");
      }
      return chain.migrate(call);
    },
  });
  const call = await connect(deps);
  const a = await oldNote(chain, env, 10n ** 16n);
  const r = await call("gloam_move_to_new_vault", { network: "robinhood", all: true });
  assert.equal(r.outcomes[0].status, "sent", JSON.stringify(r));
  const fresh = openNoteStore(env).list().find((n) => n.origin === "move")!;
  assert.equal(fresh.status, "pending");
  assert.equal(openNoteStore(env).get(a.handle)!.status, "pending", "the old note waits on its spend");

  lose = false;
  const r2 = await call("gloam_move_to_new_vault", { network: "robinhood", all: true });
  assert.equal(r2.status, "moved", JSON.stringify(r2));
  assert.equal(r2.outcomes[0].status, "finished");
  assert.equal(r2.outcomes[0].note, fresh.handle);
  const finish = chain.sent.at(-1)!.call.args;
  assert.equal(finish[0].proof, "0x", "no old-vault proof: the router skips a spent note's unshield");
  assert.equal(finish[1].commitment, fresh.commitment, "the same fresh note");
  assert.equal(openNoteStore(env).get(fresh.handle)!.status, "unspent");
  assert.ok(chain.newSeen.has(lc(fresh.commitment)));
  const [moveEntry, finishEntry] = spendLog(env);
  assert.equal(moveEntry!.status, "unconfirmed", "maybe sent: its fee keeps counting");
  assert.equal(BigInt(moveEntry!.amountWei), 10n ** 16n - chain.arrival(10n ** 16n));
  assert.equal(finishEntry!.status, "sent");
  assert.equal(finishEntry!.counts, false, "a finish spends nothing new");
});

test("move: the wallet when no relay is set, nothing without either, and plain answers where nothing can move", async () => {
  const dir = tmp();
  const chain = mockChain();
  const walletEnv = agentEnv(dir, { GLOAM_USE_RELAY: undefined, GLOAM_AGENT_PRIVATE_KEY: `0x${"11".repeat(32)}` });
  const a = await oldNote(chain, walletEnv, 10n ** 16n);
  const viaWallet = await connect(makeDeps(chain, walletEnv).deps);
  const r = await viaWallet("gloam_move_to_new_vault", { network: "robinhood", all: true });
  assert.equal(r.status, "moved", JSON.stringify(r));
  assert.equal(r.via, "wallet");
  assert.equal(openNoteStore(walletEnv).get(a.handle)!.status, "spent");

  const dir2 = tmp();
  const bareEnv = agentEnv(dir2, { GLOAM_USE_RELAY: undefined });
  await oldNote(chain, bareEnv, 10n ** 16n);
  const bare = await connect(makeDeps(chain, bareEnv).deps);
  assert.equal((await bare("gloam_move_to_new_vault", { network: "robinhood", all: true })).status, "no_signer");

  const tempo = await bare("gloam_move_to_new_vault", { network: "tempo" });
  assert.equal(tempo.status, "not_open");
  // no move router with an exit anywhere in this table: nothing to take out, nothing read
  const exit = await bare("gloam_move_exit", { network: "robinhood", note: "n-nope" });
  assert.equal(exit.status, "not_open");
  assert.match(tempo.message, /Moving is not open on Tempo testnet yet/);
  const other = networks.NETWORK_KEYS.find((k) => !["robinhood", "tempo", "robinhood-mainnet"].includes(k))!;
  assert.equal((await bare("gloam_move_to_new_vault", { network: other })).status, "nothing_to_move");
  assert.match((await bare("gloam_move_to_new_vault", { network: "robinhood", note: "n-nope" })).error, /There is no note/);
});

test("move: refused while limits are unset, invalid or expired, before anything is read or sent, and logged like a payment", async () => {
  for (const [name, over, code] of [
    ["unset", NO_LIMITS, "limits_unset"],
    ["invalid", { GLOAM_LIMITS: "off" }, "limits_invalid"],
    ["expired", { GLOAM_LIMIT_EXPIRES: "2020-01-01" }, "expired"],
  ] as const) {
    const chain = mockChain();
    const env = agentEnv(tmp(), over);
    let reads = 0;
    const { deps } = makeDeps(chain, env);
    const pc = chain.publicClient as unknown as { readContract: (...a: unknown[]) => unknown };
    const counted = new Proxy(pc, { get: (t, k) => (k === "readContract" ? (...a: unknown[]) => (reads++, t.readContract(...a)) : t[k as keyof typeof t]) });
    deps.publicClient = () => counted as unknown as Signer["publicClient"];
    const call = await connect(deps);
    const a = await oldNote(chain, env, 15n * 10n ** 18n);
    const r = await call("gloam_move_to_new_vault", { network: "robinhood", all: true });
    assert.equal(r.status, "refused", `${name}: ${JSON.stringify(r)}`);
    assert.equal(r.code, code, name);
    assert.equal(r.notes[0].handle, a.handle);
    assert.equal(chain.sent.length, 0, `${name}: nothing sent`);
    assert.equal(reads, 0, `${name}: nothing read from the chain`);
    assert.equal(openNoteStore(env).get(a.handle)!.status, "unspent");
    const log = spendLog(env);
    assert.equal(log.length, 1, name);
    assert.equal(log[0]!.tool, "move");
    assert.equal(log[0]!.status, "refused");
    // and pay refuses alike
    const gate = authorizeSpend({ tool: "pay", network: "robinhood", chainId: RH.chainId, asset: NATIVE_ASSET, amountWei: 1n, recipient: "gloamr1.x" }, env);
    assert.equal(gate.ok, false);
    assert.equal(!gate.ok && gate.refusal.code, code);
  }
  // GLOAM_LIMITS=off alone still moves, and still logs
  const chain = mockChain();
  const env = agentEnv(tmp(), { ...NO_LIMITS, GLOAM_LIMITS: "off" });
  const call = await connect(makeDeps(chain, env).deps);
  await oldNote(chain, env, 10n ** 16n);
  assert.equal((await call("gloam_move_to_new_vault", { network: "robinhood", all: true })).status, "moved");
  assert.equal(spendLog(env)[0]!.status, "sent");
});

test("move: the old vault's fee counts against the caps, the note does not; a fee over a cap is refused and the rest moves", async () => {
  const chain = mockChain();
  // A 0.01 ETH note pays a 0.00005 ETH fee: far above 0.0001 per payment as a note, under it as a fee.
  const env = agentEnv(tmp(), { GLOAM_LIMIT_MAX_PER_PAYMENT: "0.0001", GLOAM_LIMIT_MAX_PER_DAY: "0.00012" });
  const call = await connect(makeDeps(chain, env).deps);
  const a = await oldNote(chain, env, 10n ** 16n);
  const big = await oldNote(chain, env, 3n * 10n ** 16n); // fee 0.00015: over per payment
  const b = await oldNote(chain, env, 10n ** 16n); // fee 0.00005: the day reaches 0.0001
  const c = await oldNote(chain, env, 10n ** 16n); // fee 0.00005: the day would reach 0.00015
  const r = await call("gloam_move_to_new_vault", { network: "robinhood", all: true });
  assert.equal(r.status, "partly_moved", JSON.stringify(r));
  const by = new Map(r.outcomes.map((o: { note: string }) => [o.note, o])) as Map<string, { status: string; code?: string; fee?: string }>;
  assert.equal(by.get(a.handle)!.status, "moved");
  assert.equal(by.get(a.handle)!.fee, "0.00005 ETH");
  assert.equal(by.get(big.handle)!.status, "refused");
  assert.equal(by.get(big.handle)!.code, "over_per_payment");
  assert.equal(by.get(b.handle)!.status, "moved");
  assert.equal(by.get(c.handle)!.status, "refused");
  assert.equal(by.get(c.handle)!.code, "over_daily");
  assert.equal(chain.sent.length, 2);
  const store = openNoteStore(env);
  assert.equal(store.get(big.handle)!.status, "unspent", "a refused note stays where it is");
  assert.equal(store.get(c.handle)!.status, "unspent");

  const log = spendLog(env);
  const sent = log.filter((e) => e.status === "sent");
  assert.deepEqual(sent.map((e) => [e.tool, e.amount]), [["move", "0.00005"], ["move", "0.00005"]]);
  assert.match(sent[0]!.detail!, /old vault's fee on moving 0\.01 ETH/);
  assert.equal(log.filter((e) => e.status === "refused").length, 2);
  const report = await call("gloam_get_spending_report", {});
  assert.equal(report.today[0].spentToday, "0.0001");
});

test("move: an owner who lists tools must list move", async () => {
  const chain = mockChain();
  const env = agentEnv(tmp(), { GLOAM_LIMIT_TOOLS: "pay,shield" });
  const call = await connect(makeDeps(chain, env).deps);
  const a = await oldNote(chain, env, 10n ** 16n);
  const r = await call("gloam_move_to_new_vault", { network: "robinhood", note: a.handle });
  assert.equal(r.status, "refused");
  assert.equal(r.code, "tool_not_allowed");
  assert.match(r.message, /move notes to a network's new vault/);
  assert.equal(chain.sent.length, 0);

  const env2 = { ...env, GLOAM_LIMIT_TOOLS: "pay,shield,move" };
  const call2 = await connect(makeDeps(chain, env2).deps);
  assert.equal((await call2("gloam_move_to_new_vault", { network: "robinhood", note: a.handle })).status, "moved");
});

test("move: with neither a note nor all: true nothing moves and the notes are listed; both is an error", async () => {
  const chain = mockChain();
  const env = agentEnv(tmp());
  const call = await connect(makeDeps(chain, env).deps);
  const a = await oldNote(chain, env, 10n ** 16n);
  const b = await oldNote(chain, env, 2n * 10n ** 16n);
  const r = await call("gloam_move_to_new_vault", { network: "robinhood" });
  assert.equal(r.status, "choose", JSON.stringify(r));
  assert.deepEqual(r.notes.map((n: { handle: string }) => n.handle).sort(), [a.handle, b.handle].sort());
  assert.equal(chain.sent.length, 0);
  assert.equal(spendLog(env).length, 0);
  assert.equal(openNoteStore(env).get(a.handle)!.status, "unspent");
  const both = await call("gloam_move_to_new_vault", { network: "robinhood", note: a.handle, all: true });
  assert.equal(both.status, "error");
  assert.equal(chain.sent.length, 0);
});

test("on a moved network, swaps go through its post-quantum router, and pause with that switch off", { skip: !RH_MAIN }, async () => {
  // as the SDK ships: Robinhood Chain's post-quantum router is on, bound to the new vault
  const r = swapRouterFor(RH_MAIN!.chainId);
  assert.equal(r?.pq, true);
  assert.equal(r!.address.toLowerCase(), VAULT_SWAP_PQ_ADDRESS[RH_MAIN!.chainId]!.toLowerCase());
  // with its switch off, the old vault's routers take no new swaps there
  const keep = VAULT_SWAP_PQ_LIVE[RH_MAIN!.chainId] ?? null;
  VAULT_SWAP_PQ_LIVE[RH_MAIN!.chainId] = null;
  try {
    const call = await connect(makeDeps(mockChain(), agentEnv(tmp())).deps);
    const q = await call("gloam_swap_quote", { network: "robinhood-mainnet", from: "USDG", to: "ETH", amount: 1 });
    assert.equal(q.status, "not_live");
    assert.match(q.message, /paused on Robinhood Chain mainnet while balances move to its new vault/);
  } finally {
    VAULT_SWAP_PQ_LIVE[RH_MAIN!.chainId] = keep;
  }
});

test("a note in the old vault is read there on refresh", async () => {
  const dir = tmp();
  const chain = mockChain();
  const env = agentEnv(dir);
  const call = await connect(makeDeps(chain, env).deps);
  const pending = await oldNote(chain, env, 10n ** 15n, { status: "pending", pending: "create" });
  const r = await call("gloam_list_notes", { refresh: true });
  assert.ok(r.refreshed.includes(`${pending.handle}: confirmed`), JSON.stringify(r.refreshed));
  assert.equal(r.oldVault.balances[0].spendable, "0.001");
});
