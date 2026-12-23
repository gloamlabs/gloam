/**
 * Home as an overview (Duke, 13 Dec 2026): one private balance across every
 * network of the group (lib/unifiedBalance), whatever network the wallet is on,
 * with the detail one tap away in the breakdown.
 *
 * This module says, for each network, how far its figure can be trusted on this
 * device, and what the hero says about the whole: never a stale or missing
 * figure passed off as current, and never a zero that nobody confirmed.
 *
 *  - syncing: the network the wallet is on, its own sync still running
 *  - checking: a check is running for it now
 *  - unavailable: the last check failed (retry from the breakdown)
 *  - unchecked: never checked on this device; its notes here still count
 *  - stale: checked here before, long ago; refreshed quietly in the background
 *  - fresh: current. With nothing held, a confirmed zero
 *
 * Pure: hooks/useUnifiedBalance reads the store, PortfolioView and
 * HomeBreakdown draw. Checked by scripts/selftest-home-overview.mts.
 */
import type { CheckState, NetworkLine } from "./unifiedBalance";

export type RowState = "syncing" | "checking" | "unavailable" | "unchecked" | "stale" | "fresh";

/** How current one network's figure is, from the check record and the run. */
export function rowState(i: {
  key: string;
  /** The network the wallet is on: its own sync keeps it current. */
  shown: boolean;
  /** That sync is still running (a restore, the first read). */
  syncing: boolean;
  /** The network being checked now. */
  active: string | null;
  /** Networks whose last check failed in this page. */
  failed: ReadonlySet<string>;
  /** From the check record; undefined while the record is still being read. */
  check: CheckState | undefined;
}): RowState | null {
  if (i.active === i.key) return "checking";
  if (i.shown && i.syncing) return "syncing";
  if (i.failed.has(i.key)) return "unavailable";
  if (!i.check) return null;
  return i.check;
}

/** One network in the overview: how current it is, and what this device holds there. */
export type OverviewRow = {
  key: string;
  name: string;
  state: RowState | null;
  /** When it was last checked here, ms; null for never (or the network shown). */
  checkedAt: number | null;
  /** What it holds, priced; null when this device holds nothing there. */
  line: NetworkLine | null;
};

/** Holds something on this device. */
export const funded = (r: Pick<OverviewRow, "line">): boolean => Boolean(r.line && r.line.assets.length > 0);

const LATER: Record<RowState, number> = { unavailable: 0, unchecked: 1, checking: 2, syncing: 2, stale: 3, fresh: 4 };

/**
 * The breakdown's order: networks holding something first, the largest first
 * (dollars, then name); then the ones that need a look (unavailable, not
 * checked), then those being read, then confirmed zeros. Within a kind, the
 * order they came in (the network menu's).
 */
export function orderRows<R extends OverviewRow>(rows: readonly R[]): R[] {
  const withMoney = rows.filter(funded).sort((a, b) => b.line!.usd - a.line!.usd || a.name.localeCompare(b.name));
  const rest = rows
    .map((r, i) => ({ r, i }))
    .filter(({ r }) => !funded(r))
    .sort((a, b) => LATER[a.r.state ?? "syncing"] - LATER[b.r.state ?? "syncing"] || a.i - b.i)
    .map(({ r }) => r);
  return [...withMoney, ...rest];
}

/** How complete the total is: how many networks are current, and why the others aren't. */
export type Coverage = {
  networks: number;
  current: number;
  unavailable: number;
  unchecked: number;
  /** Being read now, or checked long ago and being refreshed. */
  updating: number;
  /** The record of checks is not read yet: nothing can be said. */
  unknown: boolean;
};

export function coverageOf(rows: readonly Pick<OverviewRow, "state">[]): Coverage {
  const c: Coverage = { networks: rows.length, current: 0, unavailable: 0, unchecked: 0, updating: 0, unknown: false };
  for (const r of rows) {
    if (r.state === null) c.unknown = true;
    else if (r.state === "fresh") c.current++;
    else if (r.state === "unavailable") c.unavailable++;
    else if (r.state === "unchecked") c.unchecked++;
    else c.updating++;
  }
  return c;
}

const nets = (n: number) => `${n} ${n === 1 ? "network" : "networks"}`;

/**
 * The short line under the hero's number, before "View breakdown". Says when
 * the total leaves something out and why. Stay quiet once it is complete, and
 * while networks are only being read or refreshed: the figure updates in place
 * and the breakdown says which row is syncing (founder review, 22 Dec 2026:
 * "Updating 3 networks" read as the app being slow).
 */
export function coverageLine(c: Coverage, unpriced: readonly string[]): string {
  if (c.unknown) return "";
  const parts: string[] = [];
  if (c.unavailable) parts.push(`${nets(c.unavailable)} unavailable`);
  if (c.unchecked) parts.push(c.unavailable ? `${c.unchecked} not checked` : `${nets(c.unchecked)} not checked yet`);
  if (parts.length > 1) return `Partial: ${parts.join(", ")}`;
  if (parts.length === 1) return parts[0]!;
  if (unpriced.length === 1) return `Leaves out ${unpriced[0]}, no dollar price`;
  if (unpriced.length > 1) return `Leaves out ${unpriced.length} assets with no dollar price`;
  return "";
}

/** The total is complete: every network current and every asset priced. */
export function complete(c: Coverage, unpriced: readonly string[]): boolean {
  return !c.unknown && c.current === c.networks && unpriced.length === 0;
}

/**
 * Which action leads the hero's row. Pay, once there is private money anywhere
 * on this device; Add funds while none is known (a confirmed zero, or nothing
 * found yet).
 */
export function primaryAction(rows: readonly Pick<OverviewRow, "line">[]): "pay" | "add" {
  return rows.some(funded) ? "pay" : "add";
}

/** Every network current and none holding anything: the zero is confirmed, not assumed. */
export function confirmedZero(rows: readonly Pick<OverviewRow, "line" | "state">[]): boolean {
  return rows.length > 0 && rows.every((r) => r.state === "fresh" && !funded(r));
}

/** "just now", "12 min ago", "3 h ago", "2 days ago". */
export function agoText(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 90) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h} h ago`;
  const d = Math.round(h / 24);
  return `${d} ${d === 1 ? "day" : "days"} ago`;
}

/** What a breakdown row says about how current it is. */
export function stateText(r: Pick<OverviewRow, "state" | "checkedAt" | "line">, now: number): string {
  switch (r.state) {
    case "syncing":
      return "Syncing";
    case "checking":
      return "Checking";
    case "unavailable":
      return funded(r) ? "Couldn't check. Last known amount" : "Couldn't check";
    case "unchecked":
      return funded(r) ? "Not checked on this device yet" : "Not checked on this device";
    case "stale":
      return r.checkedAt ? `Checked ${agoText(r.checkedAt, now)}, updating` : "Updating";
    case "fresh":
      return funded(r) ? "Up to date" : "Nothing here";
    default:
      return "Reading";
  }
}

/**
 * The breakdown's filter: one network or every one. Read-only: it narrows the
 * list and nothing else (never the wallet's network, never what Pay spends).
 */
export function filterRows<R extends Pick<OverviewRow, "key">>(rows: readonly R[], only: string | null): R[] {
  if (!only) return [...rows];
  const one = rows.filter((r) => r.key === only);
  return one.length ? one : [...rows];
}
