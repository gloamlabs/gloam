/**
 * The order of /admin's latest-activity feed, and its pages. Shared by the
 * server (lib/onchainMetrics keeps the feed, api/admin/activity pages it) and
 * the Overview (components/admin), so both put every row in the same place.
 *
 * Newest first: time, then block; rows at the same time and block keep a fixed
 * order by network, transaction, log index and kind, so every row has exactly
 * one place and a page boundary never moves. A page is asked for after a row
 * (its cursor), never at an offset: new rows land at the top between two
 * clicks, so an offset would show some rows twice.
 */
import type { AdminFeedRow } from "./starknetPrivacy/metrics";

/** Rows the Overview shows before Show more, and each page Show more adds. */
export const FEED_PAGE = 25;

const KINDS: ReadonlySet<string> = new Set(["deposit", "transfer", "cashout", "trade", "opened"]);

const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const blockOf = (r: Pick<AdminFeedRow, "block">) => {
  const b = Number(r.block);
  return Number.isFinite(b) ? b : 0;
};
const indexOf = (r: { i?: number }) => (typeof r.i === "number" ? r.i : -1);

/** What a row's place in the feed is decided by. */
export type FeedKey = Pick<AdminFeedRow, "ts" | "block" | "network" | "tx" | "kind"> & { i?: number };

/** Negative when `a` comes before `b` (is newer), positive after, 0 for the same row. */
export function feedOrder(a: FeedKey, b: FeedKey): number {
  return (
    b.ts - a.ts ||
    blockOf(b) - blockOf(a) ||
    cmp(a.network, b.network) ||
    cmp(a.tx, b.tx) ||
    indexOf(b) - indexOf(a) ||
    cmp(a.kind, b.kind)
  );
}

/** One row, whichever list it came in. */
export function feedId(r: FeedKey): string {
  return `${r.network}:${r.tx}:${r.block}:${indexOf(r)}:${r.kind}`;
}

/** A copy in feed order. */
export function sortFeed<T extends FeedKey>(rows: readonly T[]): T[] {
  return [...rows].sort(feedOrder);
}

/** Several lists as one, each row once, in feed order. */
export function mergeFeed<T extends FeedKey>(...lists: readonly (readonly T[])[]): T[] {
  const by = new Map<string, T>();
  for (const list of lists) for (const r of list) if (!by.has(feedId(r))) by.set(feedId(r), r);
  return sortFeed([...by.values()]);
}

/** The cursor for the page after `r`: its place, as text for an address. */
export function feedCursor(r: FeedKey): string {
  return [r.ts, r.block, r.network, r.tx, indexOf(r), r.kind].join("~");
}

/** A cursor back into a place; null when it is not one feedCursor made. */
export function parseCursor(text: string | null | undefined): FeedKey | null {
  if (!text || text.length > 300) return null;
  const parts = text.split("~");
  if (parts.length !== 6) return null;
  const [ts, block, network, tx, i, kind] = parts as [string, string, string, string, string, string];
  if (!/^\d{1,12}$/.test(ts) || !/^\d{1,20}$/.test(block) || !/^-?\d{1,6}$/.test(i)) return null;
  if (!/^[a-z0-9-]{1,40}$/.test(network) || !/^[0-9A-Za-z]{1,128}$/.test(tx) || !KINDS.has(kind)) return null;
  return { ts: Number(ts), block, network: network as FeedKey["network"], tx, i: Number(i), kind: kind as FeedKey["kind"] };
}

/**
 * The page of `rows` after `after` (from the top with none), `limit` rows at
 * most, and whether any come after it.
 */
export function feedPage<T extends FeedKey>(rows: readonly T[], after: FeedKey | null, limit: number = FEED_PAGE): { rows: T[]; more: boolean } {
  const sorted = sortFeed(rows);
  const start = after ? sorted.findIndex((r) => feedOrder(after, r) < 0) : 0;
  if (start === -1) return { rows: [], more: false };
  const page = sorted.slice(start, start + limit);
  return { rows: page, more: start + page.length < sorted.length };
}
