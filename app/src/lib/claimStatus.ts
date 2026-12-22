/**
 * What a claim link holds right now, said before anyone taps Claim: the /claim
 * page and the claim screen in the app both show it. A link only says what its
 * sender put in it, so without this a link that was already claimed, or that
 * nobody ever paid, looked exactly like a good one until the claim failed.
 *
 * Read from the vault's own history kept in this browser (lib/vaultState,
 * through lib/rhClient), the same download for everyone, so no RPC and no
 * server learns which payment someone is looking at. The commitment is worked
 * out from the link's own secret, amount and asset, so "ready" also means the
 * amount shown is the amount in the vault.
 */
import { fieldToHex, hexToField } from "@gloamtrade/sdk";
import type { Address, Hex } from "viem";
import type { GloamNetwork } from "./networks";
import { noteCommitmentPoseidon, noteNullifierPoseidon } from "./notePoseidon";
import { publicClientFor } from "./rhClient";
import { shieldPoolAbi } from "./shield";
import { vaultNetFor } from "./vaultState";

/** ready: paid and unclaimed. claimed: spent (by whoever claimed it, or taken back). empty: not in the vault. */
export type ClaimStatus = "ready" | "claimed" | "empty" | "unknown";
/** What the claim screens show: a status, or still finding out, or a link that needs its phrase first. */
export type ClaimState = ClaimStatus | "checking" | "locked";

export type ClaimFields = { chainId?: number; pool?: string; asset: string; amountWei: string; secret: string; commitment?: string };

/** The two reads a status needs, answered from the vault's history (tests pass their own). */
export type ClaimReads = { isSpent(nullifier: Hex): Promise<boolean>; seen(commitment: Hex): Promise<boolean> };

/** A sync slower than this says nothing rather than keep someone waiting: the claim itself reads the vault again. */
const GIVE_UP_MS = 25_000;

function vaultReads(net: GloamNetwork, pool: Address): ClaimReads {
  const client = publicClientFor(net);
  const read = (functionName: "isSpent" | "commitmentSeen", arg: Hex) =>
    client.readContract({ address: pool, abi: shieldPoolAbi, functionName, args: [arg] }) as Promise<boolean>;
  return { isSpent: (n) => read("isSpent", n), seen: (c) => read("commitmentSeen", c) };
}

/**
 * The status of the payment in `pack` on `net`. "unknown" whenever it can't be
 * told (a vault Gloam does not run, a read that failed or took too long), which
 * the screens show as no claim either way: never a guess that a link is dead.
 */
export async function readClaimStatus(pack: ClaimFields, net: GloamNetwork, reads?: ClaimReads, giveUpMs = GIVE_UP_MS): Promise<ClaimStatus> {
  try {
    if (pack.chainId !== undefined && pack.chainId !== net.chainId) return "unknown";
    // A link can name any contract. Only a vault Gloam runs is believed.
    const pool = (pack.pool || net.pool) as Address | null;
    if (!pool || !vaultNetFor(net.chainId, pool)) return "unknown";
    const amount = BigInt(pack.amountWei);
    if (amount <= 0n) return "empty";
    const secret = hexToField(pack.secret as Hex);
    const commitment = fieldToHex(await noteCommitmentPoseidon(secret, amount, pack.asset as Address)) as Hex;
    // The claim refuses this one and says why (MoveView claimCode).
    if (pack.commitment && pack.commitment !== "0x" && pack.commitment.toLowerCase() !== commitment.toLowerCase()) return "unknown";
    const nullifier = fieldToHex(await noteNullifierPoseidon(secret, hexToField(commitment))) as Hex;
    const from = reads ?? vaultReads(net, pool);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const slow = new Promise<null>((done) => {
      timer = setTimeout(() => done(null), giveUpMs);
    });
    const got = await Promise.race([Promise.all([from.isSpent(nullifier), from.seen(commitment)]), slow]).finally(() => clearTimeout(timer));
    if (!got) return "unknown";
    const [spent, seen] = got;
    return spent ? "claimed" : seen ? "ready" : "empty";
  } catch {
    return "unknown";
  }
}
