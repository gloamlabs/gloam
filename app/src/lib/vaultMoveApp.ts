/**
 * The browser's MoveEnv (lib/vaultMove): reads over the network's own RPC, the
 * old vault's tree, Groth16 for the old note and the post-quantum prover for
 * the new one, the relay (or the wallet) to send, and this browser's note store.
 * The recording demo answers from its pretend chain (lib/demo).
 */
import {
  depositLimitProblem,
  readDepositLimit,
  readMoveEscrow,
  UNSHIELDED_EVENT,
  VAULT_MOVE_ROUTER_ABI,
  VAULT_MOVE_ROUTER2_ABI,
  type MoveEscrowKey,
  type VaultMove,
  type VaultMoveExit,
} from "@gloamtrade/sdk";
import { encodeAbiParameters, keccak256, zeroAddress, type Address, type Hex, type PublicClient } from "viem";
import { readDemo } from "./demoFlag";
import { demoLeafIndex } from "./demo/store";
import type { GloamNetwork } from "./networks";
import { oldVaultNetwork } from "./pqVaults";
import { proveShieldInBrowser, proveUnshieldInBrowser } from "./proveClient";
import { walkLogs, walkTuning } from "./leafIndex";
import { RelaySubmitError, relayFor, relayMove, relayMoveExit, relayPreferred, waitForTx } from "./relay/client";
import { publicClientFor } from "./rhClient";
import { assetDecimals, assetLabel, dropUnsentNote, gasFor, loadLocalNotes, saveLocalNote, shieldPoolAbi, updateLocalNote } from "./shield";
import { syncShieldTree } from "./treeSync";
import { isTip403Chain, isVirtualAddress, resolveVirtualRecipient } from "./tip403";
import { confirmNoteLeaves, MoveSendError, type MoveEnv } from "./vaultMove";
import type { MoveExitEnv } from "./vaultMoveExit";
import { surelyNotSent } from "./walletErrors";

/** The router call's own work (the old vault's unshield, the new vault's insert); gasFor adds the post-quantum check. */
export const MOVE_GAS_LIMIT = 2_000_000n;

/** Relay codes after which the move may still have gone out. */
const RELAY_MAYBE_SENT = new Set(["maybe_sent", "rpc", "network", "error", "internal", "in_flight"]);

const FEE_ABI = [
  { type: "function", name: "withdrawFeeBps", stateMutability: "view", inputs: [], outputs: [{ type: "uint16" }] },
  { type: "function", name: "feeRecipient", stateMutability: "view", inputs: [], outputs: [{ type: "address" }] },
] as const;

const BALANCE_ABI = [
  { type: "function", name: "balanceOf", stateMutability: "view", inputs: [{ type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

/**
 * router.escrowFor, read from the chain: a key with an exit key asks the router with an
 * exit (`router2`, the network's moveRouter2), any other key the first router, as before.
 */
export async function readMoveEscrowFor(client: PublicClient, routers: { router: Address; router2: Address | null }, k: MoveEscrowKey): Promise<Address> {
  if (k.exitKey) {
    if (!routers.router2) throw new Error("This move went through a router this build doesn't know.");
    return (await client.readContract({
      address: routers.router2,
      abi: VAULT_MOVE_ROUTER2_ABI,
      functionName: "escrowFor",
      args: [k.nullifier, k.asset, k.amountIn, k.commitment, k.amountOut, k.exitKey],
    })) as Address;
  }
  return (await client.readContract({
    address: routers.router,
    abi: VAULT_MOVE_ROUTER_ABI,
    functionName: "escrowFor",
    args: [k.nullifier, k.asset, k.amountIn, k.commitment, k.amountOut],
  })) as Address;
}

/** The recording demo's stand-in for router.escrowFor: one address per move. */
function demoEscrow(k: MoveEscrowKey): Address {
  const h = keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "address" }, { type: "uint256" }, { type: "bytes32" }, { type: "uint256" }],
      [k.nullifier, k.asset, k.amountIn, k.commitment, k.amountOut]
    )
  );
  return `0x${h.slice(26)}` as Address;
}

/** A wallet send of the router call (wagmi in the view); the relay is used when it is on. */
export type WalletMoveSend = (call: { to: Address; args: VaultMove["call"]["args"]; gas?: bigint }) => Promise<Hex>;

async function readBool(client: PublicClient, pool: Address, fn: "isSpent" | "commitmentSeen", arg: Hex): Promise<boolean> {
  return Boolean(await client.readContract({ address: pool, abi: shieldPoolAbi, functionName: fn, args: [arg] }));
}

/**
 * The old vault's cash-out fee as the move will pay it: withdrawFeeBps, or 0
 * when no fee recipient is set (the vault then keeps nothing). A vault from
 * before the fee answers neither: no fee.
 */
export async function readOldVaultFeeBps(client: PublicClient, pool: Address): Promise<number> {
  let bps: number;
  try {
    bps = Number(await client.readContract({ address: pool, abi: FEE_ABI, functionName: "withdrawFeeBps" }));
  } catch {
    return 0;
  }
  const to = (await client.readContract({ address: pool, abi: FEE_ABI, functionName: "feeRecipient" })) as Address;
  return to.toLowerCase() === zeroAddress ? 0 : bps;
}

/** `net`'s own vault tree (the new vault on a network that moved). */
async function newVaultTree(client: PublicClient, net: GloamNetwork) {
  const tree = await syncShieldTree(client, net);
  if (!tree) throw new Error("Could not read the new vault. Try again.");
  return tree;
}

/** The tree of `old`, a network's old vault (oldVaultNetwork). */
async function oldVaultTree(client: PublicClient, old: GloamNetwork) {
  const tree = await syncShieldTree(client, old);
  if (!tree) throw new Error("Could not read the old vault. Try again.");
  return tree;
}

/**
 * The app's sync (hooks/useLocalShieldNotes): notes in `net`'s vault, or its old
 * one, counted without their leaf index (a restore drops it) get it from their
 * own vault's tree (lib/vaultMove confirmNoteLeaves). Reads nothing when none
 * needs it. True when a note changed.
 */
export function confirmNoteLeavesOn(net: GloamNetwork): Promise<boolean> {
  if (!net.pool) return Promise.resolve(false);
  const old = oldVaultNetwork(net);
  return confirmNoteLeaves({
    net,
    notes: () => [...loadLocalNotes(undefined, net), ...(old ? loadLocalNotes(undefined, old) : [])],
    update: updateLocalNote,
    newTree: () => newVaultTree(publicClientFor(net), net),
    oldTree: () => (old ? oldVaultTree(publicClientFor(net), old) : Promise.reject(new Error("This network has no old vault."))),
  });
}

export function appMoveEnv(net: GloamNetwork, owner: Address, walletSend?: WalletMoveSend): MoveEnv {
  const old = oldVaultNetwork(net);
  if (!old || !net.pool || !net.moveRouter) throw new Error("Moving is not open on this network yet.");
  const client = publicClientFor(net);
  const pool = net.pool;
  const routers = { router: net.moveRouter, router2: net.moveRouter2 };
  const demo = readDemo();
  const escrowFor = async (k: MoveEscrowKey): Promise<Address> => (demo ? demoEscrow(k) : readMoveEscrowFor(client, routers, k));
  return {
    net,
    owner,
    feeBps: () => (demo ? Promise.resolve(0) : readOldVaultFeeBps(client, old.pool!)),
    depositProblem: async (asset, amount) => {
      if (demo) return null;
      // unread: the relay's dry run (or the wallet's estimate) still refuses a move over the limit
      const limit = await readDepositLimit(client as unknown as Parameters<typeof readDepositLimit>[0], pool, asset).catch(() => null);
      return limit ? depositLimitProblem(limit, amount, net.label, assetLabel(asset), assetDecimals(asset)) : null;
    },
    oldTree: () => oldVaultTree(client, old),
    oldSpent: (nullifier) => (demo ? Promise.resolve(false) : readBool(client, old.pool!, "isSpent", nullifier)),
    newTree: () => newVaultTree(client, net),
    newSeen: (commitment) =>
      demo ? Promise.resolve(demoLeafIndex(net.chainId, commitment) != null) : readBool(client, pool, "commitmentSeen", commitment),
    escrowFor,
    escrowHolds: async (k) => {
      if (demo) return false;
      try {
        const escrow = await escrowFor(k);
        // opened already: its code is one byte that refuses every call
        const code = await client.getCode({ address: escrow });
        if (code && code !== "0x") return false;
        const held =
          k.asset.toLowerCase() === zeroAddress
            ? await client.getBalance({ address: escrow })
            : ((await client.readContract({ address: k.asset, abi: BALANCE_ABI, functionName: "balanceOf", args: [escrow] })) as bigint);
        return held > 0n && held >= k.amountOut;
      } catch {
        return null;
      }
    },
    escrowState: async (k, moveRouter) => {
      if (demo) return null;
      // the move's own router: a key it made has its escrow there
      const reads = { router: net.moveRouter!, router2: moveRouter };
      return readMoveEscrow(client as unknown as Parameters<typeof readMoveEscrow>[0], {
        router: moveRouter,
        oldVault: old.pool!,
        key: k,
        escrowFor: (key) => readMoveEscrowFor(client, reads, key),
      }).catch(() => null);
    },
    proveUnshield: (input) => proveUnshieldInBrowser(input, { system: "groth16" }),
    proveShield: (input) => proveShieldInBrowser(input, { system: "pq" }),
    send: async (call) => {
      const [spend, deposit, exitKey] = call.args;
      const relay = demo || (relayPreferred() && Boolean((await relayFor(net.chainId).catch(() => null))?.enabled));
      if (relay || !walletSend) {
        try {
          return await relayMove({
            chainId: net.chainId,
            unshieldProof: spend.proof,
            root: spend.root,
            nullifier: spend.nullifier,
            asset: spend.asset,
            amount: spend.amount,
            newCommitment: deposit.commitment,
            newAmount: deposit.amount,
            shieldProof: deposit.proof,
            // the router with an exit: the relay checks it is this network's and names the key
            ...(exitKey ? { router: call.to, exitKey } : {}),
          });
        } catch (e) {
          const maybe = e instanceof RelaySubmitError ? RELAY_MAYBE_SENT.has(e.code) : true;
          throw new MoveSendError(e instanceof Error && e.message ? e.message : "Could not send this move. Try again.", maybe);
        }
      }
      try {
        return await walletSend({ to: call.to, args: call.args, gas: gasFor(net.chainId, MOVE_GAS_LIMIT) });
      } catch (e) {
        throw new MoveSendError(
          surelyNotSent(e) ? "Not sent. Nothing moved. Try again." : "It may have been sent. Check again in a minute.",
          !surelyNotSent(e)
        );
      }
    },
    wait: (hash) => waitForTx(hash, 180_000, client),
    notes: () => loadLocalNotes(undefined, net),
    save: saveLocalNote,
    update: updateLocalNote,
    drop: dropUnsentNote,
    now: () => Date.now(),
  };
}

/** A wallet send of a move's exit (wagmi in the view); the relay is used when it is on. */
export type WalletExitSend = (call: { to: Address; args: VaultMoveExit["call"]["args"] }) => Promise<Hex>;

/**
 * The browser's MoveExitEnv (lib/vaultMoveExit): the network's RPC for the escrow and
 * the old vault's logs, Tempo's address registry for a virtual address, the relay (or
 * the wallet) to send, and this browser's note store. Null where no move has an exit
 * (no moveRouter2 on this network yet) and in the recording demo.
 */
export function appMoveExitEnv(net: GloamNetwork, walletSend?: WalletExitSend): MoveExitEnv | null {
  const old = oldVaultNetwork(net);
  if (readDemo() || !old?.pool || old.deployBlock === null || !net.pool || !net.moveRouter || !net.moveRouter2) return null;
  const client = publicClientFor(net);
  const firstRouter = net.moveRouter;
  const oldPool = old.pool;
  const oldBlock = old.deployBlock;
  const reads = (router2: Address) => ({ router: firstRouter, router2 });
  return {
    net,
    escrowFor: (k) => readMoveEscrowFor(client, reads(net.moveRouter2!), k),
    escrowState: (key, router) =>
      readMoveEscrow(client as unknown as Parameters<typeof readMoveEscrow>[0], {
        router,
        oldVault: oldPool,
        key,
        escrowFor: (k) => readMoveEscrowFor(client, reads(router), k),
      }),
    // The old vault's Unshielded of this note to this escrow: from where the chain stood when
    // the move was saved (at up to 12 blocks a second), then from the old vault's first block.
    unshieldTx: async (fresh, key, escrow) => {
      const head = await client.getBlockNumber();
      const age = Number.isFinite(fresh.createdAt) ? Math.ceil((Date.now() - fresh.createdAt) / 1000) + 3600 : null;
      const back = age === null ? null : head - BigInt(age) * 12n;
      const from = back !== null && back > oldBlock ? back : oldBlock;
      const search = (start: bigint, end: bigint) =>
        walkLogs(client, oldPool, start, end, { ...walkTuning(net.chainId, old.logRange), span: old.logRange }, {
          event: UNSHIELDED_EVENT,
          args: { nullifier: key.nullifier, asset: key.asset, to: escrow },
        });
      let logs = await search(from, head);
      if (!logs.length && from > oldBlock) logs = await search(oldBlock, from - 1n);
      return logs[0]?.transactionHash ?? null;
    },
    receiver: async (to) =>
      isTip403Chain(net.chainId) && isVirtualAddress(to)
        ? resolveVirtualRecipient({ readContract: (call) => client.readContract(call as Parameters<typeof client.readContract>[0]) }, to)
        : to,
    send: async (exit) => {
      const relay = relayPreferred() && Boolean((await relayFor(net.chainId).catch(() => null))?.enabled);
      // the relay checks the escrow was paid by this note's own unshield, so it needs that transaction
      if ((relay || !walletSend) && exit.relay.unshieldTx) {
        return relayMoveExit({
          chainId: exit.relay.chainId,
          router: exit.relay.router,
          key: exit.relay.key,
          to: exit.relay.to,
          signature: exit.relay.signature,
          unshieldTx: exit.relay.unshieldTx,
        });
      }
      if (!walletSend) throw new Error("The old vault's payment to this move can't be read yet. Try again in a minute.");
      try {
        return await walletSend({ to: exit.call.to, args: exit.call.args });
      } catch (e) {
        throw new Error(surelyNotSent(e) ? "Not sent. The money is still waiting. Try again." : "It may have been sent. Check again in a minute.");
      }
    },
    wait: (hash) => waitForTx(hash, 180_000, client),
    update: updateLocalNote,
  };
}

export { VAULT_MOVE_ROUTER_ABI, VAULT_MOVE_ROUTER2_ABI };
