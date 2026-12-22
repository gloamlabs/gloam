/**
 * The move router with an exit (GloamVaultMigrate2) in the MCP: new moves go through it with
 * the move's exit key, a move whose money waits at its escrow but can't land is reported
 * stuck, and gloam_move_exit takes that money out to one address, through the relay or the
 * agent's wallet, under the spending limits.
 *
 *   pnpm --filter @gloamtrade/mcp test
 *
 * No chain: a mock old vault, new vault and router follow the contract's rules (the escrow
 * is derived from the whole key with the exit key, the router skips a spent note's unshield,
 * an exit pays everything the escrow holds to the address the exit key signed for and opens
 * the escrow). Proofs are stubbed. The SDK's PQ_VAULTS is filled in here, before the server
 * loads, for Robinhood Chain testnet (46630) with both routers; as shipped, router2 is null
 * everywhere (test-pq-vaults covers that: nothing changes).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { encodeAbiParameters, formatUnits, keccak256, recoverAddress, type Address, type Hex } from "viem";
import {
  GLOAM_NETWORKS,
  GloamRelayError,
  IncrementalMerkleTreePoseidon,
  NATIVE_ASSET,
  PQ_VAULTS,
  cashOutFee,
  hexToField,
  makeBoundNotePoseidon,
  moveExitAccount,
  moveExitDigest,
  type MoveExitKey,
  type VaultMove,
  type VaultMoveExit,
} from "@gloamtrade/sdk";
import { openNoteStore, type NewNote } from "../src/noteStore.js";
import type { Signer } from "../src/signer.js";

type Env = Record<string, string | undefined>;

const RH = GLOAM_NETWORKS.robinhood;
const OLD = RH.pool;
const NEW = "0x0000000000000000000000000000000000009001" as Address;
const ROUTER = "0x0000000000000000000000000000000000004007" as Address;
const ROUTER2 = "0x0000000000000000000000000000000000004008" as Address;
const WALLET = "0x00000000000000000000000000000000000a11ce" as Address;
const FEE_BPS = 50;
const BUILT_AT = 9_500n;

PQ_VAULTS[RH.chainId] = { pool: NEW, deployBlock: 9_000n, router: ROUTER, router2: ROUTER2 };

const networks = await import("../src/networks.js");
const { createGloamServer } = await import("../src/server.js");
type ServerDeps = import("../src/server.js").ServerDeps;

const lc = (h: string) => h.toLowerCase();
const tmp = () => mkdtempSync(join(tmpdir(), "gloam-move-exit-"));

/** The old vault, the new vault and the router with an exit, with the contract's rules. */
function mockChain() {
  const oldTree = new IncrementalMerkleTreePoseidon();
  const oldIndex = new Map<string, number>();
  const oldSpent = new Set<string>();
  const newSeen = new Set<string>();
  const opened = new Set<string>();
  const escrowHeld = new Map<string, bigint>();
  const paidBy = new Map<string, { nullifier: string; escrow: string; hash: Hex }>();
  const receipts = new Map<string, "success" | "reverted">();
  const payouts = new Map<string, bigint>();
  const sent: { chainId: number; call: VaultMove["call"] }[] = [];
  const exits: { key: MoveExitKey; to: Address; via: "relay" | "wallet"; unshieldTx?: Hex }[] = [];
  let n = 0;
  const txHash = () => `0x${(++n).toString(16).padStart(64, "0")}` as Hex;
  const escrowFor = (nf: Hex, asset: Address, amountIn: bigint, commitment: Hex, amountOut: bigint, exitKey: Address) =>
    `0x${keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "address" }, { type: "uint256" }, { type: "bytes32" }, { type: "uint256" }, { type: "address" }],
        [nf, asset, amountIn, commitment, amountOut, exitKey]
      )
    ).slice(-40)}` as Address;
  let feeBps = FEE_BPS;
  const arrival = (amount: bigint) => amount - cashOutFee(amount, feeBps);
  const escrowOf = (args: VaultMove["call"]["args"]) => {
    const [s, d, exitKey] = args as unknown as [VaultMove["call"]["args"][0], VaultMove["call"]["args"][1], Address];
    assert.ok(exitKey, "a move through the router with an exit names its exit key");
    return escrowFor(s.nullifier, s.asset, s.amount, d.commitment, d.amount, exitKey);
  };

  async function addOld(c: Hex) {
    oldIndex.set(lc(c), await oldTree.insert(hexToField(c)));
  }

  /** The old vault's unshield to `escrow`: pays what arrives after the fee, and is found by its nullifier. */
  function unshield(nullifier: Hex, amount: bigint, escrow: Address): Hex {
    const hash = txHash();
    oldSpent.add(lc(nullifier));
    escrowHeld.set(lc(escrow), (escrowHeld.get(lc(escrow)) ?? 0n) + arrival(amount));
    paidBy.set(lc(nullifier), { nullifier: lc(nullifier), escrow: lc(escrow), hash });
    receipts.set(hash, "success");
    return hash;
  }

  /** The router's migrate (with the exit key), all or nothing. */
  function migrate(call: VaultMove["call"]): Hex {
    const hash = txHash();
    const [s, d] = call.args;
    const escrow = escrowOf(call.args);
    let ok = d.proof.length > 2 && !newSeen.has(lc(d.commitment)) && !opened.has(lc(escrow));
    if (ok && !oldSpent.has(lc(s.nullifier))) {
      ok = s.proof.length > 2 && arrival(s.amount) === d.amount;
      if (ok) unshield(s.nullifier, s.amount, escrow);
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

  /** The old note's unshield sent on its own (anyone holding its public proof can). */
  function unshieldAlone(call: VaultMove["call"]) {
    const [s] = call.args;
    unshield(s.nullifier, s.amount, escrowOf(call.args));
  }

  /** The router's exit: only for a spent note's unopened, funded escrow, signed by the exit key for this address. */
  async function exit(key: MoveExitKey, to: Address, signature: Hex): Promise<Hex> {
    const hash = txHash();
    const escrow = escrowFor(key.nullifier, key.asset, key.amountIn, key.commitment, key.amountOut, key.exitKey);
    const held = escrowHeld.get(lc(escrow)) ?? 0n;
    const signer = await recoverAddress({ hash: moveExitDigest(RH.chainId, ROUTER2, escrow, to), signature });
    const ok = oldSpent.has(lc(key.nullifier)) && !opened.has(lc(escrow)) && held > 0n && lc(signer) === lc(key.exitKey);
    if (ok) {
      escrowHeld.set(lc(escrow), 0n);
      opened.add(lc(escrow));
      payouts.set(lc(to), (payouts.get(lc(to)) ?? 0n) + held);
    }
    receipts.set(hash, ok ? "success" : "reverted");
    return hash;
  }

  const publicClient = {
    readContract: async ({ address, functionName, args }: { address: Address; functionName: string; args?: readonly unknown[] }) => {
      const a = lc(address);
      if (functionName === "isSpent" && a === lc(OLD)) return oldSpent.has(lc(String(args![0])));
      if (functionName === "isSpent") return false;
      if (functionName === "commitmentSeen" && a === lc(NEW)) return newSeen.has(lc(String(args![0])));
      if (functionName === "commitmentSeen" && a === lc(OLD)) return oldIndex.has(lc(String(args![0])));
      if (functionName === "arrivalFor" && a === lc(ROUTER2)) return arrival(args![0] as bigint);
      if (functionName === "escrowFor" && a === lc(ROUTER2)) {
        assert.equal(args!.length, 6, "the router with an exit's escrowFor takes the exit key");
        const [nf, asset, amountIn, commitment, amountOut, exitKey] = args as [Hex, Address, bigint, Hex, bigint, Address];
        return escrowFor(nf, asset, amountIn, commitment, amountOut, exitKey);
      }
      if (functionName === "withdrawFeeBps" && a === lc(OLD)) return BigInt(feeBps);
      throw new Error(`mock: no ${functionName} at ${address}`);
    },
    getCode: async ({ address }: { address: Address }) => (opened.has(lc(address)) ? ("0x60" as Hex) : undefined),
    getBalance: async ({ address }: { address: Address }) => escrowHeld.get(lc(address)) ?? 0n,
    getBlockNumber: async () => BUILT_AT,
    getLogs: async ({ address, args, fromBlock }: { address: Address; args: { nullifier: Hex; to: Address }; fromBlock: bigint }) => {
      assert.equal(lc(address), lc(OLD), "the unshield is looked for on the old vault");
      assert.ok(fromBlock >= BUILT_AT, "from the block the move was built at");
      const p = paidBy.get(lc(args.nullifier));
      return p && p.escrow === lc(args.to) ? [{ transactionHash: p.hash }] : [];
    },
    waitForTransactionReceipt: async ({ hash }: { hash: Hex }) => ({ status: receipts.get(hash) ?? "reverted", gasUsed: 50_000n, effectiveGasPrice: 1n, from: WALLET, transactionHash: hash }),
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => ({ status: receipts.get(hash) ?? "reverted" }),
  };
  const walletClient = {
    writeContract: async ({ address, functionName, args }: { address: Address; functionName: string; args: readonly unknown[] }) => {
      assert.equal(lc(address), lc(ROUTER2), "every call goes to the router with an exit");
      if (functionName === "exit") {
        const [key, to, sig] = args as [MoveExitKey, Address, Hex];
        exits.push({ key, to, via: "wallet" });
        return exit(key, to, sig);
      }
      assert.equal(functionName, "migrate");
      const call = { to: ROUTER2, data: "0x" as Hex, args: args as VaultMove["call"]["args"] };
      sent.push({ chainId: RH.chainId, call });
      return migrate(call);
    },
  };
  const syncTree = async (_client: unknown, params: { pool: Address }) => ({
    pathForCommitment: async (c: Hex) => {
      assert.equal(lc(params.pool), lc(OLD));
      return oldIndex.has(lc(c)) ? oldTree.path(oldIndex.get(lc(c))!) : null;
    },
  });
  return {
    publicClient, walletClient, syncTree, sent, exits, payouts, migrate, unshieldAlone, exit, addOld, oldSpent, newSeen, escrowHeld, arrival,
    setFee: (bps: number) => (feeBps = bps),
  };
}
type Chain = ReturnType<typeof mockChain>;

function makeDeps(chain: Chain, env: Env, extra: Partial<ServerDeps> = {}) {
  const prover = async () => async () => ({ proofBytes: `0x${"5a".repeat(64)}` as Hex });
  const deps: Partial<ServerDeps> = {
    env,
    signer: (net) =>
      env.GLOAM_AGENT_PRIVATE_KEY
        ? ({ account: { address: WALLET }, network: net, walletClient: chain.walletClient, publicClient: chain.publicClient } as unknown as Signer)
        : null,
    publicClient: () => chain.publicClient as unknown as Signer["publicClient"],
    shieldProver: prover as ServerDeps["shieldProver"],
    unshieldProver: prover as ServerDeps["unshieldProver"],
    transferProver: prover as ServerDeps["transferProver"],
    syncTree: chain.syncTree as unknown as ServerDeps["syncTree"],
    relayMove: async (chainId, call) => {
      chain.sent.push({ chainId, call });
      return chain.migrate(call);
    },
    relayMoveExit: async (exit: VaultMoveExit["relay"]) => {
      assert.ok(exit.unshieldTx, "the relay is told which transaction paid the escrow");
      assert.equal(lc(exit.router), lc(ROUTER2));
      chain.exits.push({ key: exit.key, to: exit.to, via: "relay", unshieldTx: exit.unshieldTx });
      return chain.exit(exit.key, exit.to, exit.signature);
    },
    ...extra,
  };
  return deps;
}

const seen: string[] = [];
async function connect(deps: Partial<ServerDeps>) {
  const server = createGloamServer(deps);
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "gloam-move-exit-test", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const raw = (r.content as { type: string; text: string }[])[0]!.text;
    seen.push(raw);
    return JSON.parse(raw);
  };
}

const LIMITS: Env = {
  GLOAM_LIMIT_ASSETS: "ETH",
  GLOAM_LIMIT_MAX_PER_PAYMENT: "1",
  GLOAM_LIMIT_MAX_PER_DAY: "1",
  GLOAM_LIMIT_RECIPIENTS: "any",
};
function agentEnv(dir: string, over: Env = {}): Env {
  return {
    GLOAM_AGENT_ID: "mover",
    GLOAM_NOTE_KEY: "a1".repeat(32),
    GLOAM_NOTE_STORE: join(dir, "notes.json"),
    GLOAM_SPEND_LOG: join(dir, "log.json"),
    GLOAM_USE_RELAY: "1",
    ...LIMITS,
    ...over,
  };
}
type LogEntry = { tool: string; amount: string; amountWei: string; status: string; counts?: boolean; detail?: string; recipient?: string | null; hash?: string };
const spendLog = (env: Env): LogEntry[] => (existsSync(env.GLOAM_SPEND_LOG!) ? JSON.parse(readFileSync(env.GLOAM_SPEND_LOG!, "utf8")).entries : []);

async function oldNote(chain: Chain, env: Env, amount: bigint, over: Partial<NewNote> = {}) {
  const b = await makeBoundNotePoseidon(amount, NATIVE_ASSET);
  await chain.addOld(b.commitment);
  return openNoteStore(env).add({
    network: "robinhood", chainId: RH.chainId, pool: OLD, asset: NATIVE_ASSET, symbol: "ETH", decimals: 18,
    amountWei: amount.toString(), secret: b.secret, commitment: b.commitment, nullifier: b.nullifier,
    status: "unspent", origin: "shield", createdTx: null, ...over,
  });
}

/**
 * A move left stuck: its old note's unshield lands on its own (the answer lost), and the old
 * vault's fee rose before that, so the escrow holds less than the new note and it can't land.
 */
async function stuckMove(chain: Chain, env: Env, deps: Partial<ServerDeps>, amount = 10n ** 16n) {
  const call = await connect({
    ...deps,
    relayMove: async (chainId, c) => {
      chain.sent.push({ chainId, call: c });
      chain.setFee(FEE_BPS * 2);
      chain.unshieldAlone(c);
      chain.setFee(FEE_BPS);
      throw new GloamRelayError("No answer from the relay: socket hang up", "maybe_sent");
    },
  });
  const a = await oldNote(chain, env, amount);
  const r = await call("gloam_move_to_new_vault", { network: "robinhood", note: a.handle });
  assert.equal(r.outcomes[0].status, "sent", JSON.stringify(r));
  const fresh = openNoteStore(env).list().find((n) => n.origin === "move" && n.movedFrom?.nullifier === a.nullifier)!;
  return { old: a, fresh };
}

test("the network: both move routers, the one with an exit named in gloam_info", async () => {
  const rh = networks.networkByKey("robinhood");
  assert.equal(rh.moveRouter, ROUTER);
  assert.equal(rh.moveRouter2, ROUTER2);
  assert.equal(networks.oldVaultNetwork(rh)!.moveRouter2, null);
  const call = await connect(makeDeps(mockChain(), agentEnv(tmp())));
  const info = await call("gloam_info");
  const row = info.networks.find((n: { key: string }) => n.key === "robinhood");
  assert.equal(row.moveRouterWithExit, ROUTER2);
  assert.ok(info.tools.some((t: string) => t.startsWith("gloam_move_exit")));
});

test("a new move goes through the router with an exit, with an exit key from the fresh note's secret, kept on the note", async () => {
  const chain = mockChain();
  const env = agentEnv(tmp());
  const call = await connect(makeDeps(chain, env));
  const a = await oldNote(chain, env, 10n ** 16n);
  const r = await call("gloam_move_to_new_vault", { network: "robinhood", all: true });
  assert.equal(r.status, "moved", JSON.stringify(r));
  const args = chain.sent[0]!.call.args as unknown as readonly unknown[];
  assert.equal(args.length, 3, "migrate with the exit key");
  const fresh = openNoteStore(env).get(r.outcomes[0].newNote.handle)!;
  assert.equal(lc(args[2] as string), lc(moveExitAccount(fresh.secret).address), "the exit key comes from the fresh note's secret");
  assert.equal(lc(fresh.movedFrom!.exitKey!), lc(moveExitAccount(fresh.secret).address));
  assert.equal(lc(fresh.movedFrom!.router!), lc(ROUTER2));
  assert.equal(fresh.movedFrom!.fromBlock, BUILT_AT.toString());
  assert.equal(fresh.status, "unspent");
  assert.equal(openNoteStore(env).get(a.handle)!.status, "spent");
});

test("a move whose unshield landed alone and whose escrow holds the whole note still finishes privately", async () => {
  const chain = mockChain();
  const env = agentEnv(tmp());
  let lose = true;
  const call = await connect(
    makeDeps(chain, env, {
      relayMove: async (chainId, c) => {
        chain.sent.push({ chainId, call: c });
        if (lose) {
          chain.unshieldAlone(c);
          throw new GloamRelayError("No answer from the relay: socket hang up", "maybe_sent");
        }
        return chain.migrate(c);
      },
    })
  );
  await oldNote(chain, env, 10n ** 16n);
  assert.equal((await call("gloam_move_to_new_vault", { network: "robinhood", all: true })).outcomes[0].status, "sent");
  lose = false;
  const r = await call("gloam_move_to_new_vault", { network: "robinhood", all: true });
  assert.equal(r.outcomes[0].status, "finished", JSON.stringify(r));
  const finish = chain.sent.at(-1)!.call.args as unknown as readonly [{ proof: Hex }, unknown, Address];
  assert.equal(finish[0].proof, "0x");
  assert.equal(finish.length, 3, "the finish names the same exit key");
});

test("stuck: the escrow holds less than the new note; the move tool says so and moves nothing more", async () => {
  const chain = mockChain();
  const env = agentEnv(tmp());
  const deps = makeDeps(chain, env);
  const { fresh } = await stuckMove(chain, env, deps);
  const call = await connect(deps);
  const sentBefore = chain.sent.length;
  const r = await call("gloam_move_to_new_vault", { network: "robinhood", all: true });
  assert.equal(r.outcomes[0].status, "stuck", JSON.stringify(r));
  assert.equal(r.outcomes[0].note, fresh.handle);
  assert.match(r.outcomes[0].reason, /gloam_move_exit/);
  assert.equal(r.status, "not_moved");
  assert.equal(chain.sent.length, sentBefore, "no finish is sent that can only revert");
  assert.equal(openNoteStore(env).get(fresh.handle)!.status, "pending", "the note is kept: only it holds the exit key");
});

test("exit: without an address nothing is sent and the answer says what waits", async () => {
  const chain = mockChain();
  const env = agentEnv(tmp());
  const deps = makeDeps(chain, env);
  const { old, fresh } = await stuckMove(chain, env, deps);
  const call = await connect(deps);
  for (const note of [fresh.handle, old.handle]) {
    const r = await call("gloam_move_exit", { network: "robinhood", note });
    assert.equal(r.status, "needs_to", JSON.stringify(r));
    assert.equal(r.note, fresh.handle, "the old note's handle finds its move");
    assert.equal(r.waiting, `${formatUnits(10n ** 16n - cashOutFee(10n ** 16n, FEE_BPS * 2), 18)} ETH`);
  }
  assert.equal(chain.exits.length, 0);
  assert.equal(spendLog(env).filter((e) => e.detail?.startsWith("taking")).length, 0);
});

test("exit: refused before anything is signed for an address the router refuses or that is not an address", async () => {
  const chain = mockChain();
  const env = agentEnv(tmp());
  const deps = makeDeps(chain, env);
  const { fresh } = await stuckMove(chain, env, deps);
  const call = await connect(deps);
  const logBefore = spendLog(env).length;
  for (const to of [ROUTER2, OLD, NEW, "0x0000000000000000000000000000000000000000"]) {
    const r = await call("gloam_move_exit", { network: "robinhood", note: fresh.handle, to });
    assert.equal(r.status, "refused", `${to}: ${JSON.stringify(r)}`);
  }
  assert.equal((await call("gloam_move_exit", { network: "robinhood", note: fresh.handle, to: "not an address" })).status, "error");
  assert.equal(chain.exits.length, 0, "nothing sent");
  assert.equal(spendLog(env).length, logBefore, "nothing asked of the limits");
});

test("exit through the relay: everything the escrow holds goes to the address, counted in full, the notes closed", async () => {
  const chain = mockChain();
  const env = agentEnv(tmp());
  const deps = makeDeps(chain, env);
  const { old, fresh } = await stuckMove(chain, env, deps);
  const call = await connect(deps);
  const held = 10n ** 16n - cashOutFee(10n ** 16n, FEE_BPS * 2);
  const r = await call("gloam_move_exit", { network: "robinhood", note: fresh.handle, to: WALLET });
  assert.equal(r.status, "exited", JSON.stringify(r));
  assert.equal(r.via, "relay");
  assert.equal(r.paid.amount, `${formatUnits(held, 18)} ETH`);
  assert.match(r.privacy, /public/);
  assert.equal(chain.payouts.get(lc(WALLET)), held, "the whole escrow to the address");
  const e = chain.exits.at(-1)!;
  assert.equal(e.via, "relay");
  assert.ok(e.unshieldTx, "the transaction that paid the escrow, found on the old vault");
  assert.equal(lc(e.key.exitKey), lc(moveExitAccount(fresh.secret).address));
  const store = openNoteStore(env);
  assert.equal(store.get(fresh.handle)!.status, "spent");
  assert.equal(store.get(old.handle)!.status, "spent");
  const entry = spendLog(env).find((x) => x.detail?.startsWith("taking"))!;
  assert.equal(entry.tool, "move");
  assert.equal(entry.status, "sent");
  assert.notEqual(entry.counts, false, "an exit counts: the money leaves this server's notes");
  assert.equal(BigInt(entry.amountWei), held);
  assert.equal(lc(entry.recipient!), lc(WALLET));

  const again = await call("gloam_move_exit", { network: "robinhood", note: fresh.handle, to: WALLET });
  assert.equal(again.status, "not_stuck", "a taken-out move is closed");
  const moveAgain = await call("gloam_move_to_new_vault", { network: "robinhood", all: true });
  assert.equal(moveAgain.status, "nothing_to_move");
});

test("exit from the agent's wallet, when no relay is set", async () => {
  const chain = mockChain();
  const env = agentEnv(tmp(), { GLOAM_USE_RELAY: undefined, GLOAM_AGENT_PRIVATE_KEY: `0x${"11".repeat(32)}` });
  const deps = makeDeps(chain, env);
  // the move itself from the wallet: the unshield lands alone and the answer is lost
  const call = await connect({
    ...deps,
    signer: (net) =>
      ({
        account: { address: WALLET },
        network: net,
        publicClient: chain.publicClient,
        walletClient: {
          writeContract: async (a: { functionName: string; args: readonly unknown[]; address: Address }) => {
            if (a.functionName === "migrate") {
              const c = { to: ROUTER2, data: "0x" as Hex, args: a.args as VaultMove["call"]["args"] };
              chain.sent.push({ chainId: RH.chainId, call: c });
              chain.setFee(FEE_BPS * 2);
              chain.unshieldAlone(c);
              chain.setFee(FEE_BPS);
              throw new Error("socket hang up");
            }
            return chain.walletClient.writeContract(a);
          },
        },
      }) as unknown as Signer,
  });
  const a = await oldNote(chain, env, 10n ** 16n);
  await call("gloam_move_to_new_vault", { network: "robinhood", note: a.handle });
  const fresh = openNoteStore(env).list().find((n) => n.origin === "move")!;
  assert.ok(fresh.movedFrom?.exitKey);
  const viaWallet = await connect(deps);
  const r = await viaWallet("gloam_move_exit", { network: "robinhood", note: fresh.handle, to: WALLET });
  assert.equal(r.status, "exited", JSON.stringify(r));
  assert.equal(r.via, "wallet");
  assert.equal(chain.exits.at(-1)!.via, "wallet");
  assert.ok((chain.payouts.get(lc(WALLET)) ?? 0n) > 0n);
});

test("exit: the limits refuse it like a payment (over a cap, or move not among the tools); the money still waits", async () => {
  for (const [over, code] of [
    [{ GLOAM_LIMIT_MAX_PER_PAYMENT: "0.001" }, "over_per_payment"],
    [{ GLOAM_LIMIT_TOOLS: "pay,shield" }, "tool_not_allowed"],
  ] as const) {
    const chain = mockChain();
    const env = agentEnv(tmp());
    const deps = makeDeps(chain, env);
    const { fresh } = await stuckMove(chain, env, deps);
    const call = await connect(makeDeps(chain, { ...env, ...over }));
    const r = await call("gloam_move_exit", { network: "robinhood", note: fresh.handle, to: WALLET });
    assert.equal(r.status, "refused", JSON.stringify(r));
    assert.equal(r.code, code);
    assert.equal(chain.exits.length, 0, "nothing sent");
    assert.equal(openNoteStore(env).get(fresh.handle)!.status, "pending");
  }
});

test("exit: plain answers for a move that landed, a note not part of a move, and a move through the first router", async () => {
  const chain = mockChain();
  const env = agentEnv(tmp());
  const call = await connect(makeDeps(chain, env));
  await oldNote(chain, env, 10n ** 16n);
  const moved = await call("gloam_move_to_new_vault", { network: "robinhood", all: true });
  const landed = await call("gloam_move_exit", { network: "robinhood", note: moved.outcomes[0].newNote.handle, to: WALLET });
  assert.equal(landed.status, "not_stuck");
  const plain = await oldNote(chain, env, 10n ** 15n);
  assert.equal((await call("gloam_move_exit", { network: "robinhood", note: plain.handle })).status, "error");
  // a move made before this router existed: no exit key on it
  const first = openNoteStore(env).add({
    network: "robinhood", chainId: RH.chainId, pool: NEW, asset: NATIVE_ASSET, symbol: "ETH", decimals: 18, amountWei: "1",
    secret: `0x${"01".repeat(32)}`, commitment: `0x${"02".repeat(32)}`, nullifier: `0x${"03".repeat(32)}`,
    status: "dead", origin: "move", createdTx: null, movedFrom: { nullifier: `0x${"04".repeat(32)}`, amountIn: "2" },
  });
  const r = await call("gloam_move_exit", { network: "robinhood", note: first.handle, to: WALLET });
  assert.equal(r.status, "no_exit");
  assert.match(r.message, /no exit/);
});

test("no secret or exit key's private key ever leaves the server", () => {
  for (const raw of seen) {
    assert.ok(!/"secret"/.test(raw), "no secret field in a tool result");
  }
});
