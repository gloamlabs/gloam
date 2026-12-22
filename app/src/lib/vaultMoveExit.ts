/**
 * Taking a move's money out of its escrow, for a move through the router with an
 * exit (the network's moveRouter2, GloamVaultMigrate2.exit). Off until that router
 * is deployed and filled in: no move has an exit key before then, so nothing here
 * finds anything to do.
 *
 * A move unshields the old note to its own escrow and shields the new note from
 * there, in one transaction. If the unshield ever lands alone (anyone may send it,
 * the proof is public once sent) and the new note can't follow (the new vault's
 * limit is full or closed, someone put the note's commitment in first, the token's
 * issuer blocks the router), the money waits at the escrow. The fresh note's secret
 * makes the move's exit key, which signs for one address, and the escrow pays all
 * it holds there. That address and the amount are public, next to this move, for
 * good: the money arrives in the clear, out of Gloam.
 *
 * Refused before anything is signed: an address the router refuses (the zero
 * address, the escrow, either router, either vault, the asset, GloamProofStage) or
 * a cash out would lose, and on Tempo a virtual address whose wallet is one of
 * those, or whose wallet can't be read. The chain is read first: the old note must
 * be spent and the escrow unopened and holding something.
 */
import {
  buildVaultMoveExit,
  MOVE_EXIT_NOT_AN_ADDRESS_MESSAGE,
  MOVE_EXIT_RECIPIENT_MESSAGE,
  moveExitRecipientProblem,
  type MoveEscrowReader,
  type MoveEscrowState,
  type MoveExitKey,
  type VaultMoveExit,
} from "@gloamtrade/sdk";
import { getAddress, isAddress, type Address, type Hex } from "viem";
import { cashOutTargetProblem, forwardedCashOutProblem } from "./cashOutTarget";
import type { GloamNetwork } from "./networks";
import type { LocalNote } from "./shield";

export type ExitNet = Pick<GloamNetwork, "chainId" | "pool" | "legacyVault" | "moveRouter" | "moveRouter2" | "payMemo">;

/** What an exit changes on a saved note. */
export type ExitPatch = Partial<Pick<LocalNote, "status" | "sweepPending" | "txHash" | "vaultMove">>;

/** What an exit needs from the chain, the sender and the store. Injected so tests run without a browser. */
export interface MoveExitEnv {
  net: ExitNet;
  /** router.escrowFor of the router with an exit, asked with the move's whole key. */
  escrowFor: MoveEscrowReader;
  /** Where the move's money stands at its escrow (SDK readMoveEscrow) through `router`, the move's own. */
  escrowState(key: MoveExitKey, router: Address): Promise<MoveEscrowState>;
  /** The transaction that paid the escrow (the old vault's Unshielded of this note), or null when none shows. */
  unshieldTx(fresh: LocalNote, key: MoveExitKey, escrow: Address): Promise<Hex | null>;
  /** Where a payment to `to` lands: on Tempo a virtual address's wallet, else `to`. Throws when it can't be read. */
  receiver(to: Address): Promise<Address>;
  /** Sends the exit (the relay, or the wallet); returns its hash. */
  send(exit: VaultMoveExit): Promise<Hex>;
  wait(hash: Hex): Promise<"success" | "reverted">;
  update(id: string, patch: ExitPatch): Promise<void>;
}

const same = (a: string | null | undefined, b: string | null | undefined) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

export const MOVE_EXIT_OFF_MESSAGE = "This move has no exit. It lands once the new vault takes it.";
export const MOVE_EXIT_NOTHING_MESSAGE = "Nothing waits at this move's escrow now.";
export const MOVE_EXIT_UNRESOLVED_MESSAGE = "Could not check where this Tempo address sends its money. Try again.";

/**
 * The fresh notes of `net`'s moves through the router with an exit still waiting to
 * land: each holds its exit key's details (`vaultMove`) and the old note it came from.
 */
export function movesWithExit(notes: readonly LocalNote[], net: Pick<ExitNet, "chainId" | "pool">): LocalNote[] {
  return notes.filter(
    (n) =>
      n.chainId === net.chainId &&
      same(n.pool, net.pool) &&
      n.sweepPending === true &&
      n.status !== "recovered" &&
      Boolean(n.vaultMove?.exitKey) &&
      Boolean(n.sweptFrom?.nullifier)
  );
}

/** A move's whole escrow key, from its fresh note, or null when the note is not a move with an exit. */
export function moveExitKeyOf(fresh: LocalNote): MoveExitKey | null {
  const info = fresh.vaultMove;
  const from = fresh.sweptFrom;
  if (!info?.exitKey || !from?.nullifier) return null;
  return {
    nullifier: from.nullifier,
    asset: fresh.asset,
    amountIn: BigInt(info.amountIn),
    commitment: fresh.commitment,
    amountOut: BigInt(fresh.amountWei),
    exitKey: info.exitKey,
  };
}

/** A move through the router with an exit whose money waits at its escrow and can leave by the exit. */
export type StuckMove = { fresh: LocalNote; key: MoveExitKey; router: Address; state: MoveEscrowState };

/**
 * The moves of `notes` on `net` whose money waits at the escrow now (spent, unopened,
 * holding something). A move whose escrow can't be read is left out until the next read.
 */
export async function stuckMoves(env: Pick<MoveExitEnv, "net" | "escrowState">, notes: readonly LocalNote[]): Promise<StuckMove[]> {
  if (!env.net.moveRouter2 || !env.net.legacyVault) return [];
  const out: StuckMove[] = [];
  for (const fresh of movesWithExit(notes, env.net)) {
    const key = moveExitKeyOf(fresh);
    const router = fresh.vaultMove!.router;
    if (!key) continue;
    const state = await env.escrowState(key, router).catch(() => null);
    if (state?.exitable) out.push({ fresh, key, router, state });
  }
  return out;
}

/**
 * Why `to` can't take a move's exit on `net`, or null. Everything the router refuses
 * (moveExitRecipientProblem), both move routers, and everything a cash out on this
 * network refuses (lib/cashOutTarget).
 */
export function moveExitTargetProblem(net: ExitNet, to: string, at: { escrow: Address | null; router: Address; asset: Address }): string | null {
  if (!isAddress(to, { strict: false })) return MOVE_EXIT_NOT_AN_ADDRESS_MESSAGE;
  const from = net.legacyVault?.pool;
  if (!from || !net.pool) return MOVE_EXIT_OFF_MESSAGE;
  return (
    moveExitRecipientProblem(to, { escrow: at.escrow, router: at.router, from, to: net.pool, asset: at.asset }) ??
    ([net.moveRouter, net.moveRouter2].some((r) => same(r, to)) ? MOVE_EXIT_RECIPIENT_MESSAGE : null) ??
    cashOutTargetProblem(to, net)
  );
}

export type MoveExitResult =
  | { status: "done"; hash: Hex; amount: bigint; to: Address }
  /** Sent, and not seen on chain yet: the next look settles it. */
  | { status: "landing"; hash: Hex; amount: bigint; to: Address };

/**
 * Takes the money waiting at `fresh`'s move escrow out to `to`, in the clear. Throws a
 * plain message when it is refused or surely did not go; returns how it ended when it
 * went. On success the fresh note and the old one are retired: the money left Gloam.
 */
export async function exitVaultMove(env: MoveExitEnv, fresh: LocalNote, toInput: string): Promise<MoveExitResult> {
  const net = env.net;
  const key = moveExitKeyOf(fresh);
  const router = fresh.vaultMove?.router;
  if (!key || !router || !net.moveRouter2 || !net.legacyVault || !net.pool) throw new Error(MOVE_EXIT_OFF_MESSAGE);
  if (!same(router, net.moveRouter2)) throw new Error("This move went through a router this build doesn't know. Its exit can't be sent from here.");
  const raw = toInput.trim();
  if (!isAddress(raw, { strict: false })) throw new Error(MOVE_EXIT_NOT_AN_ADDRESS_MESSAGE);
  const to = getAddress(raw);

  // the chain first: the old note spent, the escrow unopened and holding something
  const state = await env.escrowState(key, router);
  if (!state.exitable) throw new Error(MOVE_EXIT_NOTHING_MESSAGE);
  const at = { escrow: state.escrow, router, asset: key.asset };
  const problem = moveExitTargetProblem(net, to, at);
  if (problem) throw new Error(problem);
  // Tempo: a virtual address hands everything to its wallet, which has to pass the same rules
  let receiver: Address;
  try {
    receiver = getAddress(await env.receiver(to));
  } catch {
    throw new Error(MOVE_EXIT_UNRESOLVED_MESSAGE);
  }
  if (receiver !== to) {
    const forwarded = forwardedCashOutProblem(to, receiver, net);
    if (forwarded) throw new Error(forwarded);
    if (moveExitTargetProblem(net, receiver, at)) throw new Error(`That Tempo address sends everything to ${receiver}. ${MOVE_EXIT_RECIPIENT_MESSAGE}`);
  }

  const unshieldTx = fresh.vaultMove!.unshieldTx ?? (await env.unshieldTx(fresh, key, state.escrow).catch(() => null)) ?? undefined;
  if (unshieldTx && !fresh.vaultMove!.unshieldTx) await env.update(fresh.id, { vaultMove: { ...fresh.vaultMove!, unshieldTx } }).catch(() => {});
  const exit = await buildVaultMoveExit({
    chainId: net.chainId,
    router,
    vaults: { from: net.legacyVault.pool, to: net.pool },
    key,
    secretHex: fresh.secret as Hex,
    recipient: to,
    escrowFor: env.escrowFor,
    ...(unshieldTx ? { unshieldTx } : {}),
  });
  const hash = await env.send(exit);
  const r = await env.wait(hash).catch(() => null);
  if (r === "reverted") throw new Error("The exit didn't go through, and the money is still waiting. Try again in a minute.");
  if (r !== "success") return { status: "landing", hash, amount: state.held, to };
  await env.update(fresh.id, { status: "recovered", sweepPending: false, txHash: hash });
  if (fresh.sweptFrom?.id) await env.update(fresh.sweptFrom.id, { status: "recovered" }).catch(() => {});
  return { status: "done", hash, amount: state.held, to };
}
