/** Everything the activity list adds to an open account's rows (activity.ts). A part that can't be read is left out. */
import type { CashOutReceipt } from "../cashOutRecipients";
import { paidStore, rowKey, toStellar, type Known } from "./activity";
import type { Activity, Keys } from "./keys";
import { ledgerClock } from "./ledgerTime";
import { stellarPayrollStore } from "./payrollStore";
import { linksStore } from "./linkBackup";
import { activityId, recordTimes, timeOf } from "./recordTimes";

/** `soon` gets what this browser keeps at once: the times come over the network, seconds later. */
export async function readKnown(keys: Keys, rows: readonly Activity[], signal?: AbortSignal, soon?: (k: Known) => void): Promise<Known> {
  const ids = new Map(rows.filter((r) => r.record).map((r) => [rowKey(r), activityId(r.record!)]));
  const far = Promise.all([recordTimes(keys.vault, signal).catch(() => null), ledgerClock(keys.vault).catch(() => null)]);
  const [paid, runs, links, exits] = await Promise.all([
    paidStore(keys).then((s) => s.load()).catch(() => []),
    stellarPayrollStore(keys).then((s) => s.load()).catch(() => []),
    linksStore(keys).then((s) => s.load()).catch(() => []),
    // Only when a row went to another network: most accounts never load what that takes.
    rows.some((r) => r.label === "Cashed out" && r.party && !toStellar(r.party)) ? import("./cctpClient").then((c) => c.sentOut(keys)).catch(() => []) : [],
  ]);
  const own: Known = { ids, time: null, day: null, paid, payroll: runs.flatMap((r) => r.rows.filter((p) => p.status === "paid")),
    exits: new Map(exits),
    links: new Map(links.flatMap((l) => [...l.tries.map((t) => t.payment), ...(l.back ? [l.back] : [])].map((p) => [activityId([1, BigInt(p)]), l.name] as const))) };
  soon?.(own);
  const [times, day] = await far;
  return { ...own, time: times && ((id) => timeOf(times, id)), day };
}

/**
 * Who this account paid, or where it cashed out, for the addresses used most: only what is on
 * chain. A cash out's address is in the vault's own record, a payment's only in this browser. One
 * to another network is left out: its record names a contract that is used once.
 */
export async function sentTo(keys: Keys, rows: readonly Activity[], kind: "pay" | "cashout"): Promise<CashOutReceipt[]> {
  if (kind === "cashout") return rows.flatMap((r) => (r.label === "Cashed out" && r.party && toStellar(r.party) ? [{ id: rowKey(r), to: r.party, createdAt: r.ledger }] : []));
  const landed = new Set(rows.flatMap((r) => (r.label === "Sent" && r.record ? [activityId(r.record)] : [])));
  return (await (await paidStore(keys)).load()).filter((p) => landed.has(p.id));
}

/** Write down who a payment goes to, before it is sent. */
export async function keepPaid(keys: Keys, payment: bigint, to: string) {
  await (await paidStore(keys)).save({ v: 1, id: activityId([1, payment]), createdAt: Date.now(), to });
}
