/**
 * Taking a move's money out of its escrow (lib/vaultMoveExit), against an in-memory chain and store:
 *  - only moves through the router with an exit, still waiting, are looked at; none while moveRouter2 is null
 *  - a move is offered its exit only when the chain says its money waits (spent, unopened, holding something)
 *  - every address the router refuses, both move routers and what a cash out refuses are turned down
 *    before anything is signed; on Tempo a virtual address is checked as the wallet it sends to, and one
 *    whose wallet can't be read is turned down
 *  - the exit names the move's whole key and the recipient, signed by the fresh note's exit key; the relay
 *    gets the transaction that paid the escrow; both notes are retired only once the chain says it landed
 *  - a revert or a slow receipt never reads as done
 * Run: ../mcp/node_modules/.bin/tsx --tsconfig tsconfig.json scripts/selftest-vault-move-exit.mts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  PROOF_STAGE_ADDRESS,
  VAULT_MOVE_ROUTER2_ABI,
  makeBoundNotePoseidon,
  moveExitAccount,
  moveExitDigest,
  type MoveEscrowState,
  type MoveExitKey,
  type VaultMoveExit,
} from "@gloamtrade/sdk";
import { decodeFunctionData, encodeAbiParameters, keccak256, recoverAddress, zeroAddress, type Address, type Hex } from "viem";
import type { LocalNote } from "../src/lib/shield";
import type { ExitNet, ExitPatch, MoveExitEnv } from "../src/lib/vaultMoveExit";

const { exitVaultMove, movesWithExit, moveExitKeyOf, moveExitTargetProblem, stuckMoves, MOVE_EXIT_NOTHING_MESSAGE, MOVE_EXIT_UNRESOLVED_MESSAGE } = await import(
  "../src/lib/vaultMoveExit"
);

let n = 0;
const ok = (c: unknown, m: string) => {
  assert.ok(c, m);
  n++;
};
const eq = <T,>(a: T, b: T, m: string) => {
  assert.deepEqual(a, b, m);
  n++;
};
const rejects = async (p: Promise<unknown>, re: RegExp, m: string) => {
  await assert.rejects(p, re, m);
  n++;
};

const CHAIN = 46630;
const OLD: Address = "0x1111111111111111111111111111111111111111";
const NEW: Address = "0x2222222222222222222222222222222222222222";
const ROUTER: Address = "0x3333333333333333333333333333333333333333";
const USDG: Address = "0x4444444444444444444444444444444444444444";
const ROUTER2: Address = "0x6666666666666666666666666666666666666666";
const WALLET: Address = "0x7777777777777777777777777777777777777777";
const OLD_NULLIFIER: Hex = `0x${"0a".repeat(32)}`;
const TX: Hex = `0x${"cd".repeat(32)}`;

const net: ExitNet = {
  chainId: CHAIN,
  pool: NEW,
  legacyVault: { pool: OLD, deployBlock: 1n, proofSystem: "groth16" },
  moveRouter: ROUTER,
  moveRouter2: ROUTER2,
  payMemo: null,
};

const made = await makeBoundNotePoseidon(995_000n, USDG);
const exitKey = moveExitAccount(made.secret).address;
const fresh: LocalNote = {
  id: "pqm-1-abc",
  chainId: CHAIN,
  pool: NEW,
  asset: USDG,
  amountWei: "995000",
  commitment: made.commitment,
  secret: made.secret,
  nullifier: made.nullifier,
  bound: true,
  scheme: "poseidon",
  createdAt: 1,
  status: "open",
  source: "local",
  sweptFrom: { id: "old-1", nullifier: OLD_NULLIFIER },
  sweepPending: true,
  vaultMove: { router: ROUTER2, amountIn: "1000000", exitKey },
};
const oldNote: LocalNote = { ...fresh, id: "old-1", pool: OLD, amountWei: "1000000", sweptFrom: undefined, sweepPending: undefined, vaultMove: undefined };

// router.escrowFor stands in: one address per whole key
const escrowOf = (k: MoveExitKey): Address =>
  `0x${keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "address" }, { type: "uint256" }, { type: "bytes32" }, { type: "uint256" }, { type: "address" }],
      [k.nullifier, k.asset, k.amountIn, k.commitment, k.amountOut, k.exitKey]
    )
  ).slice(26)}` as Address;
const ESCROW = escrowOf({ nullifier: OLD_NULLIFIER, asset: USDG, amountIn: 1_000_000n, commitment: made.commitment, amountOut: 995_000n, exitKey });

function world(
  opts: Partial<{
    state: Partial<MoveEscrowState>;
    receiver: (to: Address) => Promise<Address>;
    wait: "success" | "reverted" | Error;
    unshieldTx: Hex | null;
    notes: LocalNote[];
  }> = {}
) {
  const store = new Map((opts.notes ?? [fresh, oldNote]).map((x) => [x.id, { ...x }]));
  const sent: VaultMoveExit[] = [];
  const reads: string[] = [];
  const env: MoveExitEnv = {
    net,
    escrowFor: async (k) => escrowOf(k as MoveExitKey),
    escrowState: async (k, router) => {
      reads.push(router);
      const escrow = escrowOf(k);
      const s = { escrow, spent: true, opened: false, held: 995_000n, ...opts.state };
      return { ...s, exitable: s.spent && !s.opened && s.held > 0n, finishable: s.spent && !s.opened && s.held >= k.amountOut };
    },
    unshieldTx: async () => (opts.unshieldTx === undefined ? TX : opts.unshieldTx),
    receiver: opts.receiver ?? (async (to) => to),
    send: async (exit) => {
      sent.push(exit);
      return `0x${"ab".repeat(32)}` as Hex;
    },
    wait: async () => {
      if (opts.wait instanceof Error) throw opts.wait;
      return opts.wait ?? "success";
    },
    update: async (id: string, patch: ExitPatch) => {
      const x = store.get(id);
      if (x) store.set(id, { ...x, ...patch });
    },
  };
  return { env, store, sent, reads };
}

// ------------------------------------------------------------------ which moves
{
  const notes: LocalNote[] = [
    fresh,
    { ...fresh, id: "v1", vaultMove: undefined },
    { ...fresh, id: "landed", sweepPending: false },
    { ...fresh, id: "retired", status: "recovered" },
    { ...fresh, id: "other-chain", chainId: 4663 },
    { ...fresh, id: "old-pool", pool: OLD },
    { ...fresh, id: "no-from", sweptFrom: undefined },
  ];
  eq(movesWithExit(notes, net).map((x) => x.id), [fresh.id], "only waiting moves through the router with an exit, on this network's vault");
  eq(moveExitKeyOf(fresh), { nullifier: OLD_NULLIFIER, asset: USDG, amountIn: 1_000_000n, commitment: made.commitment, amountOut: 995_000n, exitKey }, "the move's whole key, from its fresh note");
  eq(moveExitKeyOf({ ...fresh, vaultMove: undefined }), null, "a move through the first router has none");

  const w = world();
  const s = await stuckMoves(w.env, notes);
  eq([s.length, s[0]?.fresh.id, s[0]?.router, s[0]?.state.escrow], [1, fresh.id, ROUTER2, ESCROW], "a spent, unopened, funded escrow is offered its exit, read through the move's router");
  eq((await stuckMoves(world({ state: { opened: true } }).env, notes)).length, 0, "an opened escrow is not");
  eq((await stuckMoves(world({ state: { held: 0n } }).env, notes)).length, 0, "nor an empty one");
  eq((await stuckMoves(world({ state: { spent: false } }).env, notes)).length, 0, "nor one whose old note is not spent");
  eq((await stuckMoves({ ...w.env, net: { ...net, moveRouter2: null } }, notes)).length, 0, "nothing while the router with an exit is not filled in");
  const failing = { ...w.env, escrowState: async () => { throw new Error("rpc"); } };
  eq((await stuckMoves(failing, notes)).length, 0, "an escrow that can't be read is left for the next read");
}

// ------------------------------------------------------------------ who can't take it
{
  const at = { escrow: ESCROW, router: ROUTER2, asset: USDG };
  for (const [to, what] of [
    [zeroAddress, "the zero address"],
    [ESCROW, "the escrow"],
    [ROUTER2, "the router with an exit"],
    [ROUTER, "the first router"],
    [OLD, "the old vault"],
    [NEW, "the new vault"],
    [USDG, "the asset"],
    [PROOF_STAGE_ADDRESS, "GloamProofStage"],
  ] as const) {
    ok(moveExitTargetProblem(net, to, at), `refuses ${what}`);
    const w = world();
    await rejects(exitVaultMove(w.env, fresh, to), /address|wallet|stage|vault/i, `exitVaultMove refuses ${what}`);
    eq(w.sent.length, 0, `nothing sent to ${what}`);
  }
  ok(moveExitTargetProblem(net, "0x12", at), "not an address");
  eq(moveExitTargetProblem(net, WALLET, at), null, "a wallet is fine");
}

// ------------------------------------------------------------------ the exit
{
  const w = world();
  const r = await exitVaultMove(w.env, fresh, ` ${WALLET.toLowerCase()} `);
  eq([r.status, r.amount, r.to], ["done", 995_000n, WALLET], "the whole escrow leaves for the address");
  eq(w.sent.length, 1, "sent once");
  const exit = w.sent[0]!;
  const call = decodeFunctionData({ abi: VAULT_MOVE_ROUTER2_ABI, data: exit.call.data });
  eq(call.functionName, "exit", "an exit call");
  const [k, recipient] = call.args as unknown as [MoveExitKey, Address, Hex];
  eq([k.nullifier, k.exitKey, k.amountIn, recipient], [OLD_NULLIFIER, exitKey, 1_000_000n, WALLET], "naming the move's key and the recipient");
  eq(exit.call.to, ROUTER2, "to the move's router");
  eq(await recoverAddress({ hash: moveExitDigest(CHAIN, ROUTER2, ESCROW, WALLET), signature: exit.signature }), exitKey, "signed by the fresh note's exit key for this escrow and recipient");
  eq(exit.relay.unshieldTx, TX, "the relay gets the transaction that paid the escrow");
  eq(w.store.get(fresh.id)!.vaultMove?.unshieldTx, TX, "kept on the note");
  ok(w.store.get(fresh.id)!.status === "recovered" && !w.store.get(fresh.id)!.sweepPending, "the fresh note is retired once it landed");
  eq(w.store.get("old-1")!.status, "recovered", "and the old note too");
  eq(w.reads, [ROUTER2], "the escrow is read once, through the move's router");
}
{
  const w = world({ state: { opened: true } });
  await rejects(exitVaultMove(w.env, fresh, WALLET), new RegExp(MOVE_EXIT_NOTHING_MESSAGE.slice(0, 20)), "nothing waiting: refused");
  eq(w.sent.length, 0, "nothing sent");
}
{
  const w = world({ wait: "reverted" });
  await rejects(exitVaultMove(w.env, fresh, WALLET), /still waiting/, "a revert says the money is still waiting");
  ok(w.store.get(fresh.id)!.sweepPending && w.store.get("old-1")!.status === "open", "and retires nothing");
}
{
  const w = world({ wait: new Error("timeout") });
  const r = await exitVaultMove(w.env, fresh, WALLET);
  eq(r.status, "landing", "a slow receipt is landing, not done");
  ok(w.store.get(fresh.id)!.sweepPending && w.store.get("old-1")!.status === "open", "and retires nothing yet");
}
{
  const w = world({ unshieldTx: null });
  await exitVaultMove(w.env, fresh, WALLET);
  eq(w.sent[0]!.relay.unshieldTx, undefined, "with no unshield found, the exit goes without it (only a wallet can send that)");
}
{
  const w = world();
  await rejects(exitVaultMove(w.env, { ...fresh, vaultMove: undefined }, WALLET), /no exit/, "a move through the first router has no exit");
  await rejects(exitVaultMove(w.env, { ...fresh, vaultMove: { ...fresh.vaultMove!, router: ROUTER } }, WALLET), /router this build doesn't know/, "a move through another router is not sent from here");
  await rejects(exitVaultMove({ ...w.env, net: { ...net, moveRouter2: null } }, fresh, WALLET), /no exit/, "nothing while the router with an exit is not filled in");
  await rejects(exitVaultMove(w.env, { ...fresh, secret: (await makeBoundNotePoseidon(1n, USDG)).secret }, WALLET), /exit key/, "a note that doesn't hold the exit key is refused");
  eq(w.sent.length, 0, "none of them sent");
}

// ------------------------------------------------------------------ Tempo: a virtual address is checked as its wallet
{
  const VIRTUAL: Address = "0x12345678fdfdfdfdfdfdfdfdfdfdfdfdfdfd0001";
  const toVault = world({ receiver: async () => NEW });
  await rejects(exitVaultMove(toVault.env, fresh, VIRTUAL), /sends everything to|forwards everything to/, "a virtual address whose wallet is the vault is refused");
  eq(toVault.sent.length, 0, "nothing sent");
  const toRouter = world({ receiver: async () => ROUTER2 });
  await rejects(exitVaultMove(toRouter.env, fresh, VIRTUAL), /sends everything to|forwards everything to/, "and one whose wallet is the router");
  const unread = world({ receiver: async () => { throw new Error("registry"); } });
  await rejects(exitVaultMove(unread.env, fresh, VIRTUAL), new RegExp(MOVE_EXIT_UNRESOLVED_MESSAGE.slice(0, 20)), "one whose wallet can't be read is refused");
  eq(unread.sent.length, 0, "nothing sent");
  const fine = world({ receiver: async () => WALLET });
  const r = await exitVaultMove(fine.env, fresh, VIRTUAL);
  eq([r.status, fine.sent[0]!.recipient.toLowerCase()], ["done", VIRTUAL.toLowerCase()], "a virtual address whose wallet is a wallet takes it (signed for the address as given)");
}

// ------------------------------------------------------------------ copy
const text = ["src/lib/vaultMoveExit.ts", "src/components/app/MoveExit.tsx"].map((f) => readFileSync(new URL(`../${f}`, import.meta.url), "utf8")).join("\n");
const strings = [...text.matchAll(/"([^"\n]{12,})"/g)].map((m) => m[1]!).filter((s) => /\s/.test(s));
ok(strings.length > 5, "the copy is read");
ok(!text.includes("—"), "no em dash");
ok(/in the clear/.test(text), "it says the money arrives in the clear");
ok(strings.every((s) => !/\b(Relay|Circle|NEAR)\b/.test(s)), "no infrastructure named");

console.log(`vault move exit: ${n} passed`);
