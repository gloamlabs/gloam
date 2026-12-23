/**
 * The day a Stellar ledger closed, worked out in this browser.
 *
 * A private account's history says which ledger each move landed in, not when. Asking the network
 * for that ledger's time would say which moves are this person's, so the time is read off the line
 * between two ledgers that are the same for everyone: the one the vault was deployed in, and the
 * latest. Ledgers close at a steady pace, so the day is right; the hour isn't promised.
 */
import { STELLAR_NETS } from "../stellarNet";
import type { StellarVault } from "./deployment";

export type LedgerPoint = readonly [ledger: number, ms: number];

/** When `ledger` closed, between the two points, or null when they can't say. */
export function ledgerAt(ledger: number, first: LedgerPoint, latest: LedgerPoint): number | null {
  const span = latest[0] - first[0];
  if (span <= 0 || latest[1] <= first[1] || ledger < first[0]) return null;
  const at = first[1] + ((Math.min(ledger, latest[0]) - first[0]) / span) * (latest[1] - first[1]);
  return Math.round(at);
}

/** "Today", "Yesterday" or "12 Dec" (with the year once it isn't this one). */
export function dayText(at: number, now = Date.now()): string {
  const day = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0) return "Today";
  if (days === 1) return "Yesterday";
  const same = new Date(at).getFullYear() === new Date(now).getFullYear();
  return new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(same ? {} : { year: "numeric" }) });
}

async function closed(url: string, pick: (body: unknown) => unknown): Promise<LedgerPoint> {
  const res = await fetch(url, { cache: "no-store", referrerPolicy: "no-referrer", signal: AbortSignal.timeout(20_000) });
  const row = pick(await res.json()) as { sequence?: unknown; closed_at?: unknown } | undefined;
  const at = typeof row?.closed_at === "string" ? Date.parse(row.closed_at) : NaN;
  if (!res.ok || typeof row?.sequence !== "number" || !Number.isFinite(at)) throw new Error("No ledger time.");
  return [row.sequence, at];
}

const firsts = new Map<string, Promise<LedgerPoint>>();

/** A clock for `vault`'s ledgers. Rejects when Stellar can't say; the list then shows no days. */
export async function ledgerClock(vault: StellarVault): Promise<(ledger: number) => number | null> {
  const { horizon } = STELLAR_NETS[vault.network];
  let first = firsts.get(vault.contract);
  if (!first) {
    first = closed(horizon + "/ledgers/" + vault.ledger, (b) => b);
    firsts.set(vault.contract, first);
    first.catch(() => firsts.delete(vault.contract));
  }
  const [a, b] = await Promise.all([
    first,
    closed(horizon + "/ledgers?order=desc&limit=1", (x) => (x as { _embedded?: { records?: unknown[] } })?._embedded?.records?.[0]),
  ]);
  return (ledger) => ledgerAt(ledger, a, b);
}
