/** Everything the activity list adds to an open account's rows (activity.ts), read together. A part that can't be read is left out. */
import { paidStore, rowKey, type Known } from "./activity";
import type { Activity, Keys } from "./keys";
import { ledgerClock } from "./ledgerTime";
import { stellarPayrollStore } from "./payrollStore";
import { activityId, recordTimes, timeOf } from "./recordTimes";

export async function readKnown(keys: Keys, rows: readonly Activity[], signal?: AbortSignal): Promise<Known> {
  const ids = new Map(rows.filter((r) => r.record).map((r) => [rowKey(r), activityId(r.record!)]));
  const [times, day, paid, runs] = await Promise.all([
    recordTimes(keys.vault, signal).catch(() => null),
    ledgerClock(keys.vault).catch(() => null),
    paidStore(keys).then((s) => s.load()).catch(() => []),
    stellarPayrollStore(keys).then((s) => s.load()).catch(() => []),
  ]);
  return { ids, time: times && ((id) => timeOf(times, id)), day, paid, payroll: runs.flatMap((r) => r.rows.filter((p) => p.status === "paid")) };
}

/** Write down who a payment goes to, before it is sent. */
export async function keepPaid(keys: Keys, payment: bigint, to: string) {
  await (await paidStore(keys)).save({ v: 1, id: activityId([1, payment]), createdAt: Date.now(), to });
}
