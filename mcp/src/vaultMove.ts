/**
 * Moving notes from a network's old vault to its new, post-quantum one
 * (gloam_move_to_new_vault).
 *
 * Each note moves whole through the network's move router, in one transaction:
 * the old vault's unshield (Groth16) pays the move's own escrow, and the router
 * deposits what arrived into the new vault under a note with a FRESH secret
 * (shield proof, post-quantum). The fresh note is kept here before anything is
 * sent. The old vault keeps its cash-out fee on the way out.
 *
 * If the old note's spend lands without the deposit (its public proof sent on
 * its own, or this server's send lost after it), the money waits at the escrow,
 * which only the same fresh note can open: the next call finishes it with a new
 * shield proof of that note and no old-vault proof.
 *
 * A move goes through the spending limits like any tool that moves money: with
 * limits unset, invalid or expired, or "move" left out of an agent's tools, it
 * refuses before anything is read or sent, and every move is logged and settled
 * in the spending log. What counts against the caps is the old vault's fee, not
 * the note: the rest lands in a fresh note this server holds, so it is not spent,
 * while the fee is gone for good. Counting the whole note would also strand any
 * note above the per-payment cap, since a note in the old vault moves whole. A
 * move with no fee is checked and logged without counting.
 *
 * The caller names one note, or passes all: true to move every note in the old
 * vault on the network. With neither, nothing moves and the answer lists the notes.
 *
 * It goes through the relay when one is set (GLOAM_USE_RELAY=1 or
 * GLOAM_RELAY_URL), else from the agent's wallet.
 *
 * Once a network has a move router with an exit (moveRouter2, GloamVaultMigrate2;
 * null everywhere until it is deployed), new moves go through it with a one-time
 * exit key made from the fresh note's secret, kept on the note (movedFrom). A move
 * of it whose money waits at its escrow but can't land in the new vault (the vault
 * no longer takes it, or the old vault's fee rose past what the new note expects)
 * is "stuck", and gloam_move_exit sends that money to one address, in the clear.
 * An exit counts against the spending limits in full, with its address as the
 * recipient: the money leaves this server's notes.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { erc20Abi, formatUnits, getAddress, isAddress, type Address, type Hex, type PublicClient } from "viem";
import {
  NATIVE_ASSET,
  GloamRelayError,
  RELAY_MAYBE_SENT,
  VAULT_MOVE_ROUTER_ABI,
  VAULT_MOVE_ROUTER2_ABI,
  assertDepositAllowed,
  assertDepositWithinLiveLimit,
  buildVaultMove,
  buildVaultMoveExit,
  buildVaultMoveFinish,
  findMoveUnshieldTx,
  isMoveWithExit,
  moveAmount,
  readCashOutFeeBps,
  readMoveEscrow,
  type MoveEscrowKey,
  type Prover,
  type RelayOptions,
  type VaultMove,
  type VaultMoveExit,
} from "@gloamtrade/sdk";
import { isHeld, noteView, type NoteStore, type StoredNote } from "./noteStore.js";
import type { Spend } from "./policy.js";
import { authorizeSpend, logRefusal, settleSpend, standingRefusal, type Gate } from "./spendGuard.js";
import { describeNetwork, networkByKey, oldVaultNetwork, type McpNetwork, type NetworkKey } from "./networks.js";
import { poolTreeParams, type PoolTree } from "./poolTree.js";
import type { Signer } from "./signer.js";
import { WalletSendUnclear, walletSend } from "./walletSend.js";

type Env = Record<string, string | undefined>;
type ToolAnswer = { content: { type: "text"; text: string }[] };
type ChainClient = PublicClient;

/** What the move tool needs from the server it lives in. */
export interface MoveToolContext {
  env: Env;
  text: (value: unknown) => ToolAnswer;
  networkArg: (what: string) => z.ZodDefault<z.ZodEnum<[NetworkKey, ...NetworkKey[]]>>;
  openStore: () => { ok: true; store: NoteStore } | { ok: false; error: string };
  tryStore: (fn: () => void) => string | undefined;
  errMsg: (e: unknown) => string;
  signer: (net: McpNetwork) => Signer | null;
  /** The chain reads for a network: the signer's client when there is one, else a public one. */
  client: (net: McpNetwork) => ChainClient;
  shieldProver: (net: McpNetwork) => Promise<Prover>;
  unshieldProver: (net: McpNetwork) => Promise<Prover>;
  syncTree: PoolTree;
  relayUrl: () => string;
  relayMove: (chainId: number, call: VaultMove["call"], opts: RelayOptions) => Promise<Hex>;
  relayMoveExit: (exit: VaultMoveExit["relay"], opts: RelayOptions) => Promise<Hex>;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const POOL_READS = [
  { type: "function", name: "isSpent", stateMutability: "view", inputs: [{ type: "bytes32" }], outputs: [{ type: "bool" }] },
  { type: "function", name: "commitmentSeen", stateMutability: "view", inputs: [{ type: "bytes32" }], outputs: [{ type: "bool" }] },
] as const;

export type MoveOutcome = {
  note: string;
  symbol: string;
  amount: string;
  status: "moved" | "finished" | "sent" | "retired" | "held" | "refused" | "failed" | "stuck";
  /** What lands in the new vault (after the old vault's fee). */
  arrives?: string;
  /** What the old vault keeps: the part that counts against the spending limits. */
  fee?: string;
  /** Why the spending limits refused it. */
  code?: string;
  newNote?: ReturnType<typeof noteView>;
  hash?: Hex;
  reason?: string;
};

/** The notes in `net`'s old vault this server could move: unspent, not held, not a payment it sent. */
export function oldVaultNotes(store: NoteStore, net: McpNetwork): StoredNote[] {
  const old = net.legacyVault;
  if (!old) return [];
  return store
    .list()
    .filter((n) => n.chainId === net.chainId && same(n.pool, old.pool) && n.status === "unspent" && n.origin !== "payment");
}

/** Moves on `net` whose old note was spent but whose new note has not shown up yet. */
function movesInFlight(store: NoteStore, net: McpNetwork): StoredNote[] {
  return store
    .list()
    .filter(
      (n) =>
        n.origin === "move" &&
        n.movedFrom &&
        n.chainId === net.chainId &&
        same(n.pool, net.pool) &&
        (n.status === "dead" || (n.status === "pending" && n.pending === "create"))
    );
}

/** The fee the old vault keeps from `amount` right now, matched to what `router` says arrives (both routers answer arrivalFor alike). */
async function moveFee(client: ChainClient, router: Address, old: McpNetwork, amount: bigint): Promise<{ feeBps: number; out: bigint }> {
  const out = await client.readContract({ address: router, abi: VAULT_MOVE_ROUTER_ABI, functionName: "arrivalFor", args: [amount] });
  if (out === amount) return { feeBps: 0, out };
  const feeBps = await readCashOutFeeBps(client as Parameters<typeof readCashOutFeeBps>[0], old.pool);
  if (moveAmount(amount, feeBps) !== out) throw new Error("The old vault's fee just changed. Try again.");
  return { feeBps, out };
}

/** router.escrowFor: the first router's from five fields, the router with an exit's with the move's exit key too. */
function escrowReader(client: ChainClient, router: Address) {
  return (key: MoveEscrowKey) =>
    (key.exitKey
      ? client.readContract({
          address: router,
          abi: VAULT_MOVE_ROUTER2_ABI,
          functionName: "escrowFor",
          args: [key.nullifier, key.asset, key.amountIn, key.commitment, key.amountOut, key.exitKey],
        })
      : client.readContract({
          address: router,
          abi: VAULT_MOVE_ROUTER_ABI,
          functionName: "escrowFor",
          args: [key.nullifier, key.asset, key.amountIn, key.commitment, key.amountOut],
        })) as Promise<Address>;
}

/** A move made through the router with an exit: its router and exit key, from the note (null for a move through the first router). */
export function moveExitOf(n: StoredNote, net: McpNetwork): { router: Address; exitKey: Address } | null {
  const m = n.movedFrom;
  if (!m?.exitKey || !m.router || !net.moveRouter2 || !same(m.router, net.moveRouter2)) return null;
  return { router: net.moveRouter2, exitKey: m.exitKey };
}

const STUCK_MESSAGE = "Its money waits at the move's escrow and can't land in the new vault. Take it out to an address with gloam_move_exit (public).";

/** What a move's escrow holds of `asset`. */
function escrowHolds(client: ChainClient, escrow: Address, asset: Address): Promise<bigint> {
  return same(asset, NATIVE_ASSET)
    ? client.getBalance({ address: escrow })
    : client.readContract({ address: asset, abi: erc20Abi, functionName: "balanceOf", args: [escrow] });
}

/** Whether the move's escrow still waits with at least `amount`: not opened yet (no code) and funded. */
async function escrowWaits(client: ChainClient, escrow: Address, asset: Address, amount: bigint): Promise<"waits" | "opened" | "empty"> {
  const code = await client.getCode({ address: escrow });
  if (code && code !== "0x") return "opened";
  return (await escrowHolds(client, escrow, asset)) >= amount ? "waits" : "empty";
}

export function registerMoveTool(server: McpServer, ctx: MoveToolContext): void {
  const { text, errMsg, tryStore } = ctx;

  server.registerTool(
    "gloam_move_to_new_vault",
    {
      title: "Move to the new vault",
      description:
        "Move this server's notes from a network's old vault to its new vault, which checks post-quantum proofs. Name one note, or pass all: true to move every note in the old vault on the network; with neither, nothing moves and the answer lists the notes. Each note moves whole in one transaction to a fresh note with a new secret (kept here before anything is sent); the old vault keeps its cash-out fee on the way out. Goes through the spending limits: refused while limits are unset, invalid or expired, or when the owner lists tools without \"move\"; the fee counts against the asset's caps and the rest stays this server's. Every move is in the spending log. Returns each note's outcome: moved, held (the new vault does not take it now), refused (the limits), retired (empty or already spent), failed (nothing moved, try again) or stuck (a move whose money waits at its escrow and can't land: gloam_move_exit takes it out). Goes through the Gloam relay when GLOAM_USE_RELAY=1 or GLOAM_RELAY_URL is set, else from the agent's wallet. Also finishes a move whose old note was spent without its deposit.",
      inputSchema: {
        network: ctx.networkArg("Which network to move on:"),
        note: z.string().optional().describe("One note's handle. Give this or all: true."),
        all: z.boolean().optional().describe("true moves every note in the old vault on this network. Give this or note."),
      },
    },
    async ({ network, note, all }) => {
      if (note && all) return text({ status: "error", error: "Give note or all: true, not both." });
      const net = networkByKey(network);
      const old = oldVaultNetwork(net);
      if (!old) {
        return text({ status: "nothing_to_move", network: net.key, message: `${describeNetwork(net)} has no new vault in this version, so there is nothing to move.` });
      }
      if (!net.moveRouter) {
        return text({ status: "not_open", network: net.key, message: `Moving is not open on ${describeNetwork(net)} yet.` });
      }
      // new moves go through the router with an exit once the network has one, else through the first router as before
      const router = net.moveRouter2 ?? net.moveRouter;
      const withExit = net.moveRouter2 !== null;
      const opened = ctx.openStore();
      if (!opened.ok) return text({ status: "error", error: opened.error });
      const store = opened.store;
      const relay = ctx.relayUrl();
      const signer = ctx.signer(net);
      const client = ctx.client(net);

      const movable = oldVaultNotes(store, net).filter((n) => !note || n.handle === note);
      const named = note ? store.get(note) : undefined;
      // a note named by its handle: the old note, or the new note a move of it made
      const inFlight = movesInFlight(store, net).filter((n) => !note || n.handle === note || (named !== undefined && same(named.nullifier, n.movedFrom!.nullifier)));
      if (note && !movable.length && !inFlight.length) {
        return text({
          status: "error",
          error: !named ? `There is no note "${note}". Call gloam_list_notes.` : `Note ${note} is not waiting in ${describeNetwork(net)}'s old vault.`,
        });
      }
      if (!movable.length && !inFlight.length) {
        return text({ status: "nothing_to_move", network: net.key, message: `Nothing of this server's is in ${describeNetwork(net)}'s old vault.` });
      }
      if (!note && !all) {
        return text({
          status: "choose",
          network: net.key,
          notes: movable.map(noteView),
          ...(inFlight.length ? { finishing: inFlight.map(noteView) } : {}),
          message: "Nothing moved. Name one note (note: its handle), or pass all: true to move every note listed here. The old vault keeps its cash-out fee on each.",
        });
      }

      // The spending limits, before anything is read from the chain or sent.
      const spendOf = (n: StoredNote, amountWei: bigint): Spend => ({ tool: "move", network: net.key, chainId: net.chainId, asset: n.asset, amountWei, recipient: null });
      const blocked = standingRefusal("move", ctx.env);
      if (blocked) {
        for (const n of [...movable, ...inFlight]) {
          const amountWei = BigInt(n.movedFrom ? n.movedFrom.amountIn : n.amountWei);
          if (amountWei > 0n) logRefusal(spendOf(n, amountWei), blocked.refusal.message, ctx.env, Date.now(), { counts: false, detail: `moving ${n.handle} to the new vault` });
        }
        return text({ ...blocked.refusal, network: net.key, notes: movable.map(noteView) });
      }

      if (!relay && !signer) {
        return text({
          status: "no_signer",
          network: net.key,
          notes: movable.map(noteView),
          message: "Set GLOAM_USE_RELAY=1 to move through the Gloam relay, or GLOAM_AGENT_PRIVATE_KEY to move from the agent's wallet.",
        });
      }

      /**
       * Send a router call and wait for it. Throws a MoveSendError saying whether it may be on chain.
       * From the wallet, the receipt's fee goes to the spend's gate, success or revert.
       */
      const send = async (call: VaultMove["call"], gate: Extract<Gate, { ok: true }>): Promise<{ hash: Hex; ok: boolean }> => {
        let hash: Hex | undefined;
        try {
          hash = relay
            ? await ctx.relayMove(net.chainId, call, { url: relay })
            : await walletSend(signer!, (wallet) =>
                wallet.writeContract(
                  (isMoveWithExit(call.args)
                    ? { address: call.to, abi: VAULT_MOVE_ROUTER2_ABI, functionName: "migrate", args: call.args }
                    : { address: call.to, abi: VAULT_MOVE_ROUTER_ABI, functionName: "migrate", args: call.args }) as Parameters<typeof wallet.writeContract>[0]
                )
              );
        } catch (e) {
          const maybe = relay ? !(e instanceof GloamRelayError) || RELAY_MAYBE_SENT.has(e.code) : e instanceof WalletSendUnclear;
          throw new MoveSendError(errMsg(e), maybe, e instanceof WalletSendUnclear ? e.hash : undefined);
        }
        try {
          const receipt = await client.waitForTransactionReceipt({ hash });
          if (!relay) gate.gas.add(receipt, signer!.account.address);
          return { hash, ok: receipt.status === "success" };
        } catch (e) {
          throw new MoveSendError(`Sent (${hash}), but its receipt did not come back: ${errMsg(e)}`, true, hash);
        }
      };

      const outcomes: MoveOutcome[] = [];
      const reads = {
        spent: (nf: Hex) => client.readContract({ address: old.pool, abi: POOL_READS, functionName: "isSpent", args: [nf] }),
        seen: (c: Hex) => client.readContract({ address: net.pool, abi: POOL_READS, functionName: "commitmentSeen", args: [c] }),
      };

      // Finish moves first: their old note is spent and the money may wait at their escrow.
      for (const f of inFlight) {
        const base = { note: f.handle, symbol: f.symbol, amount: formatUnits(BigInt(f.amountWei), f.decimals) };
        let finishGate: Extract<Gate, { ok: true }> | undefined;
        try {
          if (await reads.seen(f.commitment)) {
            tryStore(() => void store.update(f.handle, { status: "unspent" }));
            outcomes.push({ ...base, status: "moved", newNote: noteView(store.get(f.handle) ?? f) });
            continue;
          }
          if (!(await reads.spent(f.movedFrom!.nullifier))) continue; // its old note is still there: moved below, or by a refresh
          const amountIn = BigInt(f.movedFrom!.amountIn);
          const out = BigInt(f.amountWei);
          // the move's own router: the one with an exit for a move made through it, else the first
          const exit = moveExitOf(f, net);
          if (f.movedFrom!.exitKey && !exit) {
            outcomes.push({ ...base, status: "failed", reason: "This move went through a move router this version does not know. Update the Gloam MCP and try again." });
            continue;
          }
          const fRouter = exit?.router ?? net.moveRouter;
          const key: MoveEscrowKey = { nullifier: f.movedFrom!.nullifier, asset: f.asset, amountIn, commitment: f.commitment, amountOut: out, ...(exit ? { exitKey: exit.exitKey } : {}) };
          const escrow = await escrowReader(client, fRouter)(key);
          const state = await escrowWaits(client, escrow, f.asset, out);
          if (exit && state === "empty" && (await escrowHolds(client, escrow, f.asset)) > 0n) {
            // some of it waits, less than the new note: the old vault's fee rose after the move was made
            outcomes.push({ ...base, status: "stuck", reason: STUCK_MESSAGE });
            continue;
          }
          if (state !== "waits") {
            // Spent by another move of the same note (or opened already: landed, or taken out): this one can never land.
            if (f.status !== "dead") tryStore(() => void store.markDead(f.handle));
            continue;
          }
          if (exit) {
            // the new vault must still take it, or the finish can only revert: then the exit is the way out
            try {
              assertDepositAllowed(net.chainId, f.asset, out);
              await assertDepositWithinLiveLimit(client as Parameters<typeof assertDepositWithinLiveLimit>[0], net.chainId, f.asset, out, net.pool);
            } catch (e) {
              outcomes.push({ ...base, status: "stuck", reason: `The new vault does not take it now (${errMsg(e)}). ${STUCK_MESSAGE}` });
              continue;
            }
          }
          // Checked and logged, not counted: the fee was counted when the old note was spent.
          const gate = authorizeSpend(spendOf(f, out), ctx.env, Date.now(), { counts: false, relay: Boolean(relay), detail: `finishing the move of ${f.handle} to the new vault` });
          if (!gate.ok) {
            outcomes.push({ ...base, status: "refused", code: gate.refusal.code, reason: gate.refusal.message });
            continue;
          }
          finishGate = gate;
          const fin = await buildVaultMoveFinish({
            router: fRouter,
            nullifier: f.movedFrom!.nullifier,
            asset: f.asset,
            amountIn,
            fresh: { secretHex: f.secret, amount: out },
            proveShield: await ctx.shieldProver(net),
            ...(exit ? { exitKey: exit.exitKey } : {}),
          });
          const sent = await send(fin.call, gate);
          settleSpend(gate, sent.ok ? "sent" : "reverted", { hash: sent.hash });
          finishGate = undefined;
          tryStore(() => void store.update(f.handle, sent.ok ? { status: "unspent", createdTx: sent.hash } : { createdTx: sent.hash }));
          outcomes.push(
            sent.ok
              ? { ...base, status: "finished", hash: sent.hash, newNote: noteView(store.get(f.handle) ?? f) }
              : {
                  ...base,
                  status: "failed",
                  hash: sent.hash,
                  reason: exit
                    ? "The finish reverted. The money still waits for this note; try again, or take it out to an address with gloam_move_exit (public)."
                    : "The finish reverted. The money still waits for this note; try again.",
                }
          );
        } catch (e) {
          const maybe = e instanceof MoveSendError && e.maybeSent;
          const hash = e instanceof MoveSendError ? e.hash : undefined;
          if (finishGate) settleSpend(finishGate, maybe ? "unconfirmed" : "failed", { ...(hash ? { hash } : {}), reason: errMsg(e) });
          outcomes.push({ ...base, status: maybe ? "sent" : "failed", reason: errMsg(e), ...(hash ? { hash } : {}) });
        }
      }

      let feeShown: number | null = null;
      for (const n of movable) {
        const amount = BigInt(n.amountWei);
        const base = { note: n.handle, symbol: n.symbol, amount: formatUnits(amount, n.decimals) };
        if (isHeld(n)) {
          outcomes.push({ ...base, status: "held", reason: "Its last private swap reverted. Call gloam_list_notes with refresh first, which moves it to a fresh note, then move that." });
          continue;
        }
        if (amount <= 0n) {
          tryStore(() => void store.update(n.handle, { status: "spent" }));
          outcomes.push({ ...base, status: "retired", reason: "Holds nothing, so there is nothing to move." });
          continue;
        }
        let reserved = false;
        let fresh: StoredNote | undefined;
        let sending = false;
        let gate: Extract<Gate, { ok: true }> | undefined;
        try {
          if (await reads.spent(n.nullifier)) {
            tryStore(() => void store.update(n.handle, { status: "spent", recheck: false }));
            outcomes.push({ ...base, status: "retired", reason: "Already moved or spent." });
            continue;
          }
          const { feeBps, out } = await moveFee(client, router, old, amount);
          feeShown = feeBps;
          if (out <= 0n) {
            outcomes.push({ ...base, status: "retired", reason: "Holds less than the old vault's fee, so nothing would arrive." });
            continue;
          }
          try {
            assertDepositAllowed(net.chainId, n.asset, out);
            await assertDepositWithinLiveLimit(client as Parameters<typeof assertDepositWithinLiveLimit>[0], net.chainId, n.asset, out, net.pool);
          } catch (e) {
            outcomes.push({ ...base, status: "held", reason: `The new vault does not take it now: ${errMsg(e)}` });
            continue;
          }
          // The fee is what the move spends: it counts against the caps. With no fee, the move is checked and logged only.
          const fee = amount - out;
          const feeText = `${formatUnits(fee, n.decimals)} ${n.symbol}`;
          const checked = fee > 0n
            ? authorizeSpend(spendOf(n, fee), ctx.env, Date.now(), { relay: Boolean(relay), detail: `the old vault's fee on moving ${base.amount} ${n.symbol} (${n.handle}) to the new vault` })
            : authorizeSpend(spendOf(n, amount), ctx.env, Date.now(), { counts: false, relay: Boolean(relay), detail: `moving ${n.handle} to the new vault, no fee` });
          if (!checked.ok) {
            outcomes.push({ ...base, status: "refused", fee: feeText, code: checked.refusal.code, reason: checked.refusal.message });
            continue;
          }
          gate = checked;
          store.reserveForSpend(n.handle, (x) => (same(x.pool, old.pool) ? null : `Note ${x.handle} is not in the old vault.`), { move: true });
          reserved = true;
          const path = await (await ctx.syncTree(client, poolTreeParams(old))).pathForCommitment(n.commitment);
          if (!path) throw new Error("Not in the vault yet. Wait for it to confirm, then try again.");
          // where an exit would look for this move's unshield: it can't land before the proof is made
          const fromBlock = withExit ? await client.getBlockNumber().catch(() => null) : null;
          const mv = await buildVaultMove({
            router,
            secretHex: n.secret,
            amount,
            asset: n.asset,
            path,
            feeBps,
            escrowFor: escrowReader(client, router),
            proveUnshield: await ctx.unshieldProver(old),
            proveShield: await ctx.shieldProver(net),
            withExit,
          });
          // The fresh note before anything is sent: once the old note's proof is out, only it can take the money.
          fresh = store.add({
            network: net.key,
            chainId: net.chainId,
            pool: net.pool,
            asset: n.asset,
            symbol: n.symbol,
            decimals: n.decimals,
            amountWei: mv.newNote.amount.toString(),
            secret: mv.newNote.secret,
            commitment: mv.newNote.commitment,
            nullifier: mv.newNote.nullifier,
            status: "pending",
            pending: "create",
            origin: "move",
            createdTx: null,
            movedFrom: {
              nullifier: mv.nullifier,
              amountIn: amount.toString(),
              // a move through the router with an exit: its router and exit key, so a stuck one can be taken out
              ...(mv.exitKey ? { router, exitKey: mv.exitKey, ...(fromBlock !== null ? { fromBlock: fromBlock.toString() } : {}) } : {}),
            },
            label: `moved from ${n.handle}`,
          });
          sending = true;
          const sent = await send(mv.call, gate);
          tryStore(() => void store.update(n.handle, { spentTx: sent.hash }));
          tryStore(() => void store.update(fresh!.handle, { createdTx: sent.hash }));
          if (sent.ok) {
            settleSpend(gate, "sent", { hash: sent.hash });
            gate = undefined;
            tryStore(() => void store.update(n.handle, { status: "spent", spentTx: sent.hash }));
            tryStore(() => void store.update(fresh!.handle, { status: "unspent", createdTx: sent.hash }));
            outcomes.push({ ...base, status: "moved", arrives: formatUnits(out, n.decimals), fee: feeText, hash: sent.hash, newNote: noteView(store.get(fresh.handle) ?? fresh) });
            continue;
          }
          // Reverted. If the old note is spent anyway its money may wait at the escrow: the next call finishes it.
          const spentAnyway = await reads.spent(n.nullifier).catch(() => null);
          settleSpend(gate, spentAnyway === false ? "reverted" : "unconfirmed", { hash: sent.hash });
          gate = undefined;
          if (spentAnyway === false) {
            tryStore(() => void store.markDead(fresh!.handle));
            tryStore(() => void store.update(n.handle, { status: "unspent", recheck: true }));
            outcomes.push({ ...base, status: "failed", hash: sent.hash, reason: "The move did not go through. Nothing moved. Try again." });
          } else {
            outcomes.push({ ...base, status: "sent", hash: sent.hash, reason: "Still landing. Call this again in a minute." });
          }
        } catch (e) {
          const maybe = e instanceof MoveSendError && e.maybeSent;
          if (gate) settleSpend(gate, maybe ? "unconfirmed" : "failed", { ...(e instanceof MoveSendError && e.hash ? { hash: e.hash } : {}), reason: errMsg(e) });
          if (maybe) {
            if (e.hash) {
              tryStore(() => void store.update(n.handle, { spentTx: e.hash }));
              tryStore(() => void store.update(fresh!.handle, { createdTx: e.hash! }));
            }
            outcomes.push({ ...base, status: "sent", reason: "Still landing. Call this again in a minute.", ...(e.hash ? { hash: e.hash } : {}) });
          } else {
            // Nothing went out. A proof the relay saw stays valid until the note is spent, so a fresh note it was
            // made for is kept (dead) in case that proof is sent alone; one never shown to anyone is dropped.
            if (fresh) tryStore(() => (sending ? void store.markDead(fresh!.handle) : store.remove(fresh!.handle)));
            if (reserved) tryStore(() => void store.update(n.handle, { status: "unspent", ...(sending ? { recheck: true } : {}) }));
            outcomes.push({ ...base, status: "failed", reason: errMsg(e) });
          }
        }
      }

      const moved = outcomes.filter((o) => o.status === "moved" || o.status === "finished").length;
      const left = outcomes.filter((o) => o.status === "failed" || o.status === "sent" || o.status === "held" || o.status === "refused" || o.status === "stuck").length;
      return text({
        status: left ? (moved ? "partly_moved" : "not_moved") : "moved",
        network: net.key,
        via: relay ? "relay" : "wallet",
        ...(feeShown !== null ? { oldVaultFee: `${feeShown / 100}% of each note, kept by the old vault` } : {}),
        outcomes,
        limits: "Each move's fee counts against this agent's spending limits for the asset; the rest stays this server's. Every move is in the spending log (gloam_get_spending_report).",
        privacy:
          "A move is public in its amount: the old vault shows that much leaving and the new vault a deposit of what arrived, in one transaction. The new note has a fresh secret, so its later spends do not link back to the move.",
      });
    }
  );
  server.registerTool(
    "gloam_move_exit",
    {
      title: "Take out a stuck move",
      description:
        "Take out the money of a move to the new vault that can't land: its old note is spent and its money waits at the move's escrow, but the new vault won't take it (gloam_move_to_new_vault reports it as stuck). Sends everything the escrow holds to one 0x address you give, signed with the move's own exit key. Only for moves made through a move router with an exit. Public: the address and the amount show on chain next to the move, for good. Goes through the spending limits like a payment: the whole amount counts against the asset's caps and the address is checked as a recipient; \"move\" must be among the owner's tools. Without `to`, nothing is sent and the answer says what waits. Through the Gloam relay when GLOAM_USE_RELAY=1 or GLOAM_RELAY_URL is set, else from the agent's wallet.",
      inputSchema: {
        network: ctx.networkArg("Which network the move is on:"),
        note: z.string().describe("The move's new note handle (gloam_list_notes shows it), or the old note's it moved."),
        to: z.string().optional().describe("The 0x address the waiting money goes to. Public. Leave out to see what waits first."),
      },
    },
    async ({ network, note, to }) => {
      const net = networkByKey(network);
      const old = oldVaultNetwork(net);
      if (!old || !net.moveRouter2) {
        return text({ status: "not_open", network: net.key, message: `${describeNetwork(net)} has no move router with an exit in this version, so there is nothing to take out.` });
      }
      const opened = ctx.openStore();
      if (!opened.ok) return text({ status: "error", error: opened.error });
      const store = opened.store;
      const named = store.get(note);
      if (!named) return text({ status: "error", error: `There is no note "${note}". Call gloam_list_notes.` });
      // the move's new note: the one named, or the latest move made of the old note named
      const fresh =
        named.origin === "move" && named.movedFrom
          ? named
          : store
              .list()
              .filter((n) => n.origin === "move" && n.movedFrom && n.chainId === net.chainId && same(n.movedFrom.nullifier, named.nullifier))
              .at(-1);
      if (!fresh?.movedFrom || fresh.chainId !== net.chainId) return text({ status: "error", error: `Note ${note} is not part of a move on ${describeNetwork(net)}.` });
      const exit = moveExitOf(fresh, net);
      if (!exit) {
        return text({
          status: "no_exit",
          note: fresh.handle,
          message: "This move went through a move router with no exit. Its money lands with gloam_move_to_new_vault.",
        });
      }
      if (fresh.status === "unspent" || (fresh.status === "pending" && fresh.pending !== "create") || fresh.status === "spent") {
        return text({ status: "not_stuck", note: fresh.handle, message: "This move landed: its note is in the new vault." });
      }
      const client = ctx.client(net);
      const moved = fresh.movedFrom;
      const amountIn = BigInt(moved.amountIn);
      const key: MoveEscrowKey = { nullifier: moved.nullifier, asset: fresh.asset, amountIn, commitment: fresh.commitment, amountOut: BigInt(fresh.amountWei), exitKey: exit.exitKey };
      let state: Awaited<ReturnType<typeof readMoveEscrow>>;
      try {
        state = await readMoveEscrow(client as Parameters<typeof readMoveEscrow>[0], { router: exit.router, oldVault: old.pool, key });
      } catch (e) {
        return text({ status: "error", error: `Could not read this move's escrow: ${errMsg(e)}` });
      }
      const units = (wei: bigint) => `${formatUnits(wei, fresh.decimals)} ${fresh.symbol}`;
      if (!state.spent) {
        return text({ status: "not_stuck", note: fresh.handle, message: "Its old note is not spent, so nothing waits at the escrow. Move it with gloam_move_to_new_vault." });
      }
      if (state.opened || state.held === 0n) {
        if (state.opened && fresh.status !== "dead") tryStore(() => void store.markDead(fresh.handle));
        return text({ status: "nothing_waiting", note: fresh.handle, message: state.opened ? "This move is over: it landed, or its money was taken out." : "Nothing waits at this move's escrow." });
      }
      if (!to) {
        return text({
          status: "needs_to",
          note: fresh.handle,
          waiting: units(state.held),
          ...(state.finishable ? { mayStillLand: "The escrow holds the whole note, so gloam_move_to_new_vault may still land it privately. Try that first." } : {}),
          message: "Nothing sent. Name a 0x address (to) for the waiting money. It is public, next to this move, and goes through the owner's limits.",
        });
      }
      if (!isAddress(to, { strict: false })) return text({ status: "error", error: "to must be a 0x address." });
      const recipient = getAddress(to);
      const relay = ctx.relayUrl();
      const signer = ctx.signer(net);
      if (!relay && !signer) {
        return text({ status: "no_signer", note: fresh.handle, message: "Set GLOAM_USE_RELAY=1 to send through the Gloam relay, or GLOAM_AGENT_PRIVATE_KEY to send from the agent's wallet." });
      }

      // the router's own refusals and a cash out's, before the limits are asked: nothing is signed for an address that would lose it
      let built: VaultMoveExit;
      try {
        built = await buildVaultMoveExit({
          chainId: net.chainId,
          router: exit.router,
          vaults: { from: old.pool, to: net.pool },
          key,
          secretHex: fresh.secret,
          recipient,
          escrowFor: escrowReader(client, exit.router),
        });
      } catch (e) {
        return text({ status: "refused", note: fresh.handle, error: errMsg(e) });
      }

      // the whole amount leaves this server's notes for a public address: it counts, and the address is a recipient
      const gate = authorizeSpend(
        { tool: "move", network: net.key, chainId: net.chainId, asset: fresh.asset, amountWei: state.held, recipient },
        ctx.env,
        Date.now(),
        { relay: Boolean(relay), detail: `taking ${units(state.held)} out of the move of ${fresh.handle} to ${recipient}` }
      );
      if (!gate.ok) return text({ ...gate.refusal, note: fresh.handle });

      let hash: Hex | undefined;
      try {
        if (relay) {
          // the relay asks for the transaction that paid the escrow before it sends anything
          const fromBlock = moved.fromBlock ? BigInt(moved.fromBlock) : old.deployBlock;
          const unshieldTx = await findMoveUnshieldTx(client as Parameters<typeof findMoveUnshieldTx>[0], {
            oldVault: old.pool,
            nullifier: moved.nullifier,
            asset: fresh.asset,
            escrow: built.escrow,
            fromBlock,
          });
          if (!unshieldTx) throw new MoveSendError("The vault's payment to this move's escrow does not show yet. Try again in a minute.", false);
          hash = await ctx.relayMoveExit({ ...built.relay, unshieldTx }, { url: relay });
        } else {
          hash = await walletSend(signer!, (wallet) =>
            wallet.writeContract({ address: exit.router, abi: VAULT_MOVE_ROUTER2_ABI, functionName: "exit", args: built.call.args } as Parameters<typeof wallet.writeContract>[0])
          );
        }
      } catch (e) {
        const maybe = e instanceof MoveSendError ? e.maybeSent : relay ? !(e instanceof GloamRelayError) || RELAY_MAYBE_SENT.has(e.code) : e instanceof WalletSendUnclear;
        const sentHash = e instanceof WalletSendUnclear ? e.hash : undefined;
        const logWarning = settleSpend(gate, maybe ? "unconfirmed" : "failed", { ...(sentHash ? { hash: sentHash } : {}), reason: errMsg(e) });
        return text({
          status: maybe ? "sent" : "failed",
          note: fresh.handle,
          ...(sentHash ? { hash: sentHash } : {}),
          ...(logWarning ? { logWarning } : {}),
          error: errMsg(e),
          check: maybe ? "It may have gone out. Call this again in a minute: a finished exit reads as nothing waiting." : "Nothing went out. The money still waits at the move's escrow.",
        });
      }
      const receipt = await client.waitForTransactionReceipt({ hash }).catch(() => null);
      if (receipt && !relay) gate.gas.add(receipt, signer!.account.address);
      const ok = receipt?.status === "success";
      if (ok) {
        tryStore(() => void store.update(fresh.handle, { status: "spent", spentTx: hash, recheck: false }));
        const oldNote = store.list().find((n) => n.chainId === net.chainId && same(n.pool, old.pool) && same(n.nullifier, moved.nullifier));
        if (oldNote && oldNote.status !== "spent") tryStore(() => void store.update(oldNote.handle, { status: "spent", recheck: false }));
      }
      const logWarning = settleSpend(gate, ok ? "sent" : receipt?.status === "reverted" ? "reverted" : "unconfirmed", { hash });
      return text({
        status: ok ? "exited" : receipt?.status === "reverted" ? "reverted" : "sent",
        note: fresh.handle,
        ...(logWarning ? { logWarning } : {}),
        hash,
        explorer: `${net.explorer}/tx/${hash}`,
        via: relay ? "relay" : "wallet",
        paid: { amount: units(state.held), to: recipient },
        ...(receipt?.status === "reverted" ? { check: "The exit reverted. The money still waits at the move's escrow; try again." } : {}),
        ...(!receipt ? { check: "Sent, still landing. Call this again in a minute: a finished exit reads as nothing waiting." } : {}),
        privacy: "An exit is public: the address and the amount show on chain, next to this move.",
      });
    }
  );
}

/** A send that threw: whether it may still be on chain, and its hash when known. */
export class MoveSendError extends Error {
  constructor(
    message: string,
    readonly maybeSent: boolean,
    readonly hash?: Hex
  ) {
    super(message);
    this.name = "MoveSendError";
  }
}
