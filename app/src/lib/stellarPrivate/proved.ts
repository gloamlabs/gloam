/**
 * The spend markers this browser has put in proofs of funds (holderProof.ts), sealed for the
 * account. A cash out from here moves those notes on before it pays (moves.ts `shown`): its record
 * is public and names the marker, the address and the amount together, so a reader of the proof
 * would otherwise see where the money went. Another device doesn't know about them.
 */
import { localList, type ListAccount } from "./localList";
import type { RunStorage } from "../starknetPrivacy/payrollStore";

/** `id`: the marker, in decimal. */
export type Proved = { v: 1; id: string; createdAt: number };
const isProved = (v: unknown): v is Proved => {
  const o = v as Proved | null;
  return !!o && typeof o === "object" && o.v === 1 && typeof o.id === "string" && /^[1-9][0-9]{0,77}$/.test(o.id) && Number.isFinite(o.createdAt);
};

export const provedStore = (keys: ListAccount, storage?: RunStorage) =>
  localList<Proved>(keys, { name: "proved", isItem: isProved, keepOthers: 1000, ...(storage ? { storage } : {}) });
