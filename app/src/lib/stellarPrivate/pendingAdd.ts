/**
 * An add that was signed and hadn't been seen to land when the page closed.
 *
 * The transaction is written down, sealed, before it is handed to Stellar. When the account is open
 * again the vault's own history says what became of it: it is there, or the time it could still
 * land in has passed and it isn't. Stellar is never asked about that transaction by itself, and
 * until one of the two is certain the add is "on its way", never done.
 *
 * Pure but for the store. Checked by scripts/selftest-stellar-pending-add.mts.
 */
import type { RunStorage } from "../starknetPrivacy/payrollStore";
import type { Activity } from "./keys";
import { localList, type ListAccount } from "./localList";
import type { RecordTimes } from "./recordTimes";

export type PendingAdd = {
  v: 1;
  /** The transaction's hash. */
  id: string;
  createdAt: number;
  /** Seconds: Stellar can't take the transaction after this. */
  expiry: number;
  /** Base units. */
  amount: string;
  /** The public wallet it is from. */
  from: string;
  /** How many adds of this amount from this wallet the account already had. */
  before: number;
};

/** After an add's time is up, how long until a read of the vault is sure to have it if it landed. */
export const SETTLE_MS = 60_000;

export function isPendingAdd(v: unknown): v is PendingAdd {
  const r = v as Partial<PendingAdd> | null;
  return Boolean(r) && r!.v === 1 && typeof r!.id === "string" && /^[0-9a-f]{64}$/.test(r!.id) && typeof r!.createdAt === "number" && Number.isFinite(r!.createdAt) &&
    Number.isSafeInteger(r!.expiry) && r!.expiry! > 0 && typeof r!.amount === "string" && /^[1-9]\d*$/.test(r!.amount) &&
    typeof r!.from === "string" && /^G[A-Z2-7]{55}$/.test(r!.from) && Number.isSafeInteger(r!.before) && r!.before! >= 0;
}

export const pendingAddStore = (keys: ListAccount, storage?: RunStorage) =>
  localList<PendingAdd>(keys, { name: "adds", isItem: isPendingAdd, keep: () => true, keepOthers: 0, ...(storage ? { storage } : {}) });

type Row = Pick<Activity, "label" | "amount" | "party" | "asset">;
/** The account's adds of `amount` from `from`, in the vault's history. */
export const addsLike = (rows: readonly Row[], asset: string, from: string, amount: bigint) =>
  rows.filter((r) => r.label === "Shielded" && r.asset === asset && r.party === from && r.amount === amount).length;

export type Fate = "landed" | "failed" | "waiting";

/**
 * What became of each add, by a read of the vault that began at `readAt`. The shared list of
 * transactions (`times`) settles it by name; without it, one more add of that amount from that
 * wallet than there was before is that add.
 */
export function fates(pending: readonly PendingAdd[], rows: readonly Row[], asset: string, times: RecordTimes | null, readAt: number): Map<string, Fate> {
  const txs = new Set(times ? [...times.values()].map((t) => t.tx) : []);
  const out = new Map<string, Fate>();
  const oldest = [...pending].sort((a, b) => a.createdAt - b.createdAt);
  for (const p of oldest) if (txs.has(p.id)) out.set(p.id, "landed");
  for (const p of oldest) {
    if (out.has(p.id)) continue;
    const like = oldest.filter((o) => o.from === p.from && o.amount === p.amount && o.before >= p.before);
    const more = addsLike(rows, asset, p.from, BigInt(p.amount)) - p.before - like.filter((o) => out.get(o.id) === "landed").length;
    out.set(p.id, more > 0 ? "landed" : readAt > p.expiry * 1000 + SETTLE_MS ? "failed" : "waiting");
  }
  return out;
}
