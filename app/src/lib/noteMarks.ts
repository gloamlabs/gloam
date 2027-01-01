/**
 * What another of a person's devices wrote on a note this browser already holds. The backup
 * is one copy, and a save here replaces it: a mark left out here is gone for both.
 */
import type { LocalNote } from "./shield";

/** Times a proof of this note left the device. Set once and never taken back, so the later one stands. */
const TIMES = ["fundsProofAt", "swapProofAt", "proofOutAt"] as const;

const isTime = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v > 0;

/** The marks on `theirs` that `mine`, the same note, doesn't have. Null when there are none. */
export function newMarks(mine: LocalNote, theirs: LocalNote): Partial<LocalNote> | null {
  if (mine.chainId !== theirs.chainId || !sameHex(mine.commitment, theirs.commitment) || !sameHex(mine.secret, theirs.secret)) return null;
  const marks: Partial<LocalNote> = {};
  for (const k of TIMES) {
    const t = theirs[k];
    if (isTime(t) && t > (mine[k] ?? 0)) marks[k] = t;
  }
  return Object.keys(marks).length ? marks : null;
}

const sameHex = (a: unknown, b: unknown) => typeof a === "string" && typeof b === "string" && a.toLowerCase() === b.toLowerCase();
