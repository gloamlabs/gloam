/**
 * The activity list on Stellar (components/app/StellarActivity): what the private account did and
 * was paid, newest first.
 *
 * The rows come from the vault's history, opened on this device (keys.ts replay). Three things are
 * added to them, and none is asked for by row:
 *  - the hour and the transaction, from one list of every record in the vault that is the same for
 *    whoever reads it (recordTimes.ts). A row it doesn't have shows its day (ledgerTime.ts).
 *  - who a payment went to. The chain can't say, so it is known only here: this browser writes it
 *    down, sealed, before the payment is sent. Payroll's runs say it for theirs. One payroll can
 *    pay many people at once: its row says how many, and never names one of them.
 *  - where a cash out went and who added, which the vault's own public record says. One to another
 *    network is recorded as paid to a contract made for it (cctpOut.ts), which means nothing to the
 *    person: where that sent it is known to this browser, or said to be another network.
 * What nothing says is said to be unknown, never guessed.
 *
 * Pure but for the store. Checked by scripts/selftest-stellar-activity.mts.
 */
import type { RunStorage } from "../starknetPrivacy/payrollStore";
import type { Activity } from "./keys";
import { localList, type ListAccount } from "./localList";

/** A payment this browser made: who it went to. Its id is the vault's record id, so a payment that never landed matches nothing. */
export type PaidRecord = {
  v: 1;
  id: string;
  createdAt: number;
  /** The private address paid. */
  to: string;
};

/** A private address is about 1,700 characters, so not without end. */
export const KEEP_PAID = 150;
const TAG = /^gs(t)?1\.[\w-]{1666}\.[0-9a-f]{12}$/;

export function isPaidRecord(v: unknown): v is PaidRecord {
  const r = v as Partial<PaidRecord> | null;
  return Boolean(r) && r!.v === 1 && typeof r!.id === "string" && /^[0-9a-f]{64}$/.test(r!.id) &&
    typeof r!.createdAt === "number" && Number.isFinite(r!.createdAt) && typeof r!.to === "string" && TAG.test(r!.to);
}

export const paidStore = (keys: ListAccount, storage?: RunStorage) =>
  localList<PaidRecord>(keys, { name: "paid", isItem: isPaidRecord, keepOthers: KEEP_PAID, ...(storage ? { storage } : {}) });

export type ActivityKind = "added" | "received" | "paid" | "cashedOut";
export type ActivityItem = {
  id: string;
  kind: ActivityKind;
  amount: bigint;
  /** A payment received: waiting to be accepted, accepted, or taken back by its sender. */
  status: "open" | "final" | "taken back" | null;
  /** Ms. `exact`: the hour is known, not only the day. */
  at: number | null;
  exact: boolean;
  tx: string | null;
  /** The other side, or null when nothing on this device says. */
  party: string | null;
  /** The name a payroll list gave them, or a claim link's. */
  name: string | null;
  /** The other network a cash out went to: "" when this browser doesn't know which. Null for one on Stellar. */
  network: string | null;
  /** A payroll: how many people it paid. `exact`: this browser's run of it says so. Otherwise the most it can have been, as the vault shows it. */
  people: { n: number; exact: boolean } | null;
  /** Paid as a claim link (who claimed it isn't known, even here), or one of this account's own taken back. */
  link: boolean;
};

type Row = Pick<Activity, "label" | "ledger" | "amount" | "status" | "record" | "party" | "payroll" | "note">;
/** What is known besides the rows. Each part may be missing; the list still shows. */
export type Known = {
  /** Vault record ids, by rowKey. */
  ids: ReadonlyMap<string, string>;
  time: ((id: string) => { tx: string; at: number } | null) | null;
  day: ((ledger: number) => number | null) | null;
  paid: readonly PaidRecord[];
  /** Payroll's rows that were paid: who, how much, and the transaction. */
  payroll: readonly { name: string; address: string; amount: string; hash?: string }[];
  /** Claim links sent from here: the names they were given, by the vault record of the payment into them, and of the move that took one back. */
  links: ReadonlyMap<string, string>;
  /** Cash outs to other networks made here, by the contract each was paid to: the address and the network. */
  exits: ReadonlyMap<string, { to: string; network: string }>;
};

const KIND: Record<Activity["label"], ActivityKind> = { Shielded: "added", Received: "received", Sent: "paid", "Cashed out": "cashedOut" };
/** What names a row before its record id is worked out. */
export const rowKey = (r: Pick<Activity, "record">) => (r.record ? `${r.record[0]}:${r.record[1]}` : "");

/** Whether a cash out's address is an account on Stellar, not the contract of one to another network. */
export const toStellar = (address: string) => address.startsWith("G");

export function buildActivity(rows: readonly Row[], known: Known | null): ActivityItem[] {
  const paid = new Map(known?.paid.map((p) => [p.id, p.to]));
  return rows.map((r, i) => {
    const key = rowKey(r);
    const id = known?.ids.get(key) ?? null;
    const time = id ? (known?.time?.(id) ?? null) : null;
    const kind = KIND[r.label];
    let party = r.party ?? null;
    let name: string | null = null;
    let network: string | null = null;
    let people: ActivityItem["people"] = null;
    const link = (kind === "paid" || kind === "received") && id !== null && known!.links.has(id);
    if (kind === "cashedOut" && party && !toStellar(party)) {
      const exit = known?.exits.get(party);
      party = exit?.to ?? null;
      // Before this browser's own record of it is read, nothing is said.
      network = known && (exit?.network ?? "");
    }
    if (r.payroll) {
      const team = time ? known!.payroll.filter((p) => p.hash === time.tx) : [];
      const whole = team.length > 0 && team.reduce((sum, p) => sum + BigInt(p.amount), 0n) === r.amount;
      people = whole ? { n: new Set(team.map((p) => p.address)).size, exact: true } : { n: r.payroll, exact: false };
    } else if (link) name = known!.links.get(id!) || null;
    else if (kind === "paid" && id) {
      party = paid.get(id) ?? null;
      // One transaction may pay several people: the amount has to match too, and only one of them.
      const team = time ? known!.payroll.filter((p) => p.hash === time.tx && p.amount === r.amount.toString()) : [];
      if (team.length === 1 && (!party || party === team[0]!.address)) {
        party = team[0]!.address;
        name = team[0]!.name || null;
      }
    }
    return {
      // One payroll can pay the same account twice: two rows of one record, apart by their notes.
      id: key ? (r.note === undefined || r.note === r.record![1] ? key : `${key}:${r.note}`) : `${r.label}-${r.ledger}-${i}`,
      kind,
      amount: r.amount,
      status: r.status ?? null,
      at: time?.at ?? known?.day?.(r.ledger) ?? null,
      exact: time !== null,
      tx: time?.tx ?? null,
      party,
      name,
      network,
      people,
      link,
    };
  });
}

/** The kinds worth a filter, in one order: none while there is only one kind of row. */
export function activityKinds(items: readonly ActivityItem[]): ActivityKind[] {
  const has = new Set(items.map((i) => i.kind));
  const kinds = (["received", "paid", "added", "cashedOut"] as const).filter((k) => has.has(k));
  return kinds.length > 1 ? kinds : [];
}
