/**
 * When each of the vault's records landed, and in which transaction.
 *
 * A private account's history says which ledger a move landed in, not the hour or the transaction,
 * and asking Stellar about one of them would say whose it is. So Gloam's server lists every record
 * the vault has (timesServer.ts, api/stellar/history-times), the same list for whoever asks. The
 * whole of it comes down and this browser finds its own rows in it.
 *
 * Stellar's nodes keep events for about a week, so a record older than the list has no row. Its day
 * is still read off the ledger (ledgerTime.ts), and it has no link.
 */
import type { StellarVault } from "./deployment";
import { MAX_RECORDS, recordId } from "./recordBatch";
import { toWord } from "./field";
import type { TreeEvent } from "./history";

/** A record's name in the list: the start of its id, long enough that no two share it. */
export const SHORT_ID = 24;
/** Its name, its transaction, and when it closed (seconds). */
export type TimeRow = readonly [id: string, tx: string, at: number];
export type RecordTimes = ReadonlyMap<string, { tx: string; at: number }>;

/** The id of the record an activity row names (keys.ts Activity `record`). */
export const activityId = (record: readonly [0 | 1 | 2 | 3, bigint]) => recordId(record[0], toWord(record[1]));
/** The id of the record that added notes to the vault: a deposit, a payment or a payroll. */
export const eventId = (e: Pick<TreeEvent, "kind" | "leaves">) => activityId([e.kind === "shield" ? 0 : e.kind === "payroll" ? 3 : 1, e.leaves[0]!]);

export function readTimes(body: unknown, vault: Pick<StellarVault, "contract">): RecordTimes {
  const b = body as { vault?: unknown; rows?: unknown } | null;
  if (b?.vault !== vault.contract || !Array.isArray(b.rows) || b.rows.length > MAX_RECORDS) throw new Error("Not this vault's times.");
  const out = new Map<string, { tx: string; at: number }>();
  for (const r of b.rows as unknown[]) {
    if (!Array.isArray(r) || typeof r[0] !== "string" || !/^[0-9a-f]{24}$/.test(r[0]) || typeof r[1] !== "string" || !/^[0-9a-f]{64}$/.test(r[1]) ||
        !Number.isSafeInteger(r[2]) || r[2] <= 0) throw new Error("Not a list of times.");
    out.set(r[0], { tx: r[1], at: r[2] * 1000 });
  }
  return out;
}

/** The whole list. The request says nothing about who asks or why. */
export async function recordTimes(vault: StellarVault, signal?: AbortSignal): Promise<RecordTimes> {
  const stop = AbortSignal.timeout(20_000);
  const res = await fetch("/api/stellar/history-times" + (vault.network === "mainnet" ? "?network=mainnet" : ""), {
    credentials: "omit", referrerPolicy: "no-referrer", signal: signal ? AbortSignal.any([signal, stop]) : stop,
  });
  if (!res.ok) throw new Error("Times unavailable.");
  return readTimes(await res.json(), vault);
}

export const timeOf = (times: RecordTimes | null, id: string) => times?.get(id.slice(0, SHORT_ID)) ?? null;
