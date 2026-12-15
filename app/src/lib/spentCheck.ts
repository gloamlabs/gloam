/**
 * Which of this browser's notes the vault already shows spent. Through the
 * app's read client (lib/rhClient) each note is looked up in the vault's
 * spends kept in this browser (lib/vaultState): the notes asked about at once
 * share one read of the vault's recent logs, and no nullifier is sent to an
 * RPC. (It used to send every unspent note's nullifier in one Multicall3 call,
 * on every sync: the whole set, to whoever ran the RPC.)
 *
 * The rule is the one the vault view always used: a note with a secret and a
 * nullifier that is not already marked spent here is asked about; one the
 * vault answers `true` for is marked spent; one whose read fails is left as
 * it is (asked again on the next sync). Chain-only rows (no secret) are never
 * asked about, so the notes can be checked before the wallet's deposits are
 * read from the chain.
 */

import type { Hex, PublicClient } from "viem";
import type { GloamNetwork } from "./networks";
import { markNoteRecovered, notesOnNetwork, shieldPoolAbi, type LocalNote } from "./shield";

/** The notes of `net` the vault is asked about. */
export function spentCheckCandidates(notes: readonly LocalNote[], net: Pick<GloamNetwork, "chainId" | "pool">): LocalNote[] {
  return notesOnNetwork(notes, net).filter(
    (n) => n.nullifier && n.nullifier !== "0x" && n.status !== "recovered" && n.secret && n.secret !== "0x"
  );
}

/**
 * Look up each candidate note of `net`'s vault at once and mark the spent
 * ones. True when any was marked. `client` is the app's read client, which
 * answers isSpent from this browser (a self-test passes its own).
 */
export async function markSpentNotes(
  client: Pick<PublicClient, "readContract">,
  notes: readonly LocalNote[],
  net: Pick<GloamNetwork, "chainId" | "pool">,
  mark: (id: string) => void = markNoteRecovered
): Promise<boolean> {
  const pool = net.pool;
  if (!pool) return false;
  const candidates = spentCheckCandidates(notes, net);
  const answers = await Promise.allSettled(
    candidates.map(
      (n) =>
        client.readContract({
          address: pool,
          abi: shieldPoolAbi,
          functionName: "isSpent",
          args: [n.nullifier as Hex],
        }) as Promise<boolean>
    )
  );
  let any = false;
  answers.forEach((a, i) => {
    if (a.status === "fulfilled" && a.value === true) {
      mark(candidates[i]!.id);
      any = true;
    }
  });
  return any;
}
