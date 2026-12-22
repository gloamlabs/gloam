"use client";

/**
 * Activity on Solana: what the private account did and what it was paid,
 * newest first, drawn as the other networks' activity list is
 * (StarknetActivity). Rows come from lib/solanaRings/activity: the history the
 * open account already decrypted here, with this browser's own records (claim
 * links, payroll, cash outs) naming the rows they match exactly. Showing it
 * asks nobody about a transaction.
 */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { activityDay, activityTime } from "@/lib/activityTime";
import { useHideAmounts } from "@/lib/hideAmounts";
import { buildSolanaActivity, type SolanaActivityEngine, type SolanaActivityItem, type SolanaActivityRecords, type SolanaHistoryRow } from "@/lib/solanaRings/activity";
import { demoActivity } from "@/lib/solanaRings/activityDemo";
import { ringsActivity } from "@/lib/solanaRings/activityRecords";
import { ringsExplorerTx, SOLANA_NAME, type RingsNetwork } from "@/lib/solanaRings/config";
import type { SlotWhen } from "@/lib/solanaRings/slotClock";
import { SealDots } from "@/components/ui/SealDots";
import { ActivityIcon } from "./ActivityIcon";
import { formatSolAmount, shortSol, useSolana } from "./SolanaAccount";

/** Rows shown before View all. */
export const ACTIVITY_SHORT = 5;

type When = (slot: bigint) => SlotWhen | null;
type Read = { rows: SolanaHistoryRow[]; records: SolanaActivityRecords | null };

export function SolanaActivity() {
  const sol = useSolana();
  const { demo, network, session, sentLinks, demoMoves } = sol ?? {};
  const engine = useMemo<SolanaActivityEngine | null>(() => {
    if (session) return ringsActivity(session);
    return demo && network && sentLinks && demoMoves ? demoActivity(network, sentLinks, demoMoves) : null;
  }, [demo, network, session, sentLinks, demoMoves]);
  if (!sol?.address || !engine) return null;
  return (
    <SolanaActivityList
      key={sol.address}
      engine={engine}
      balances={sol.balances}
      linksTick={sol.linksTick}
      busy={Boolean(sol.task)}
      onRetry={() => void sol.refresh()}
    />
  );
}

/** The list for one account. It reads again whenever the balance does (`balances`) or a sent link changes (`linksTick`). */
function SolanaActivityList({
  engine,
  balances,
  linksTick,
  busy,
  onRetry,
}: {
  engine: SolanaActivityEngine;
  balances: Record<string, bigint> | null;
  linksTick: number;
  busy: boolean;
  onRetry: () => void;
}) {
  const [hidden] = useHideAmounts();
  const [read, setRead] = useState<Read | "failed" | null>(null);
  const [when, setWhen] = useState<When>(() => engine.when);

  useEffect(() => {
    if (!balances) return;
    let live = true;
    const load = async () => {
      const records = await engine.records().catch(() => null);
      const rows = engine.rows();
      if (live) setRead({ rows, records });
    };
    void load().catch(() => live && setRead("failed"));
    // The current slot, when the clock needs one: the times just shown may read closer now.
    void engine.tick().then((closer) => {
      if (live && closer) setWhen(() => (slot: bigint) => engine.when(slot));
    });
    return () => {
      live = false;
    };
  }, [engine, balances, linksTick]);

  const items = useMemo(() => (read && read !== "failed" ? buildSolanaActivity({ network: engine.network, ...read }) : null), [engine, read]);
  const reading = balances ? read === null || (read === "failed" && busy) : busy;
  return <SolanaActivityCard view={items ? "list" : reading ? "reading" : "error"} items={items ?? []} network={engine.network} hidden={hidden} when={when} onRetry={onRetry} />;
}

/** The card in each of its states. Exported for the self-test's render check. */
export function SolanaActivityCard({
  view,
  items,
  network,
  hidden,
  when,
  onRetry,
}: {
  view: "reading" | "error" | "list";
  items: readonly SolanaActivityItem[];
  network: RingsNetwork;
  hidden: boolean;
  when: When;
  onRetry: () => void;
}) {
  return (
    <section className="gl-card flex flex-col overflow-hidden" aria-labelledby="sol-activity-title">
      <header className="shrink-0 pb-3 pt-5 max-sm:px-5 sm:px-6">
        <h2 id="sol-activity-title" className="text-[17px] text-foreground">
          Activity
        </h2>
        <p className="mt-0.5 text-[13px] text-mute">Payments, adds and cash outs on {SOLANA_NAME}</p>
      </header>
      {view === "reading" ? (
        <div className="border-t border-line">
          <p role="status" aria-live="polite" className="pt-3 text-[12.5px] text-mute max-sm:px-5 sm:px-6">
            Reading your activity...
          </p>
          <ul aria-hidden>
            {[0, 1, 2].map((i) => (
              <li key={i} className="flex min-h-[60px] items-center gap-3 max-sm:px-5 sm:px-6">
                <span className="h-9 w-9 shrink-0 animate-pulse rounded-full bg-surface" />
                <span className="flex-1 space-y-2">
                  <span className="block h-3 w-32 animate-pulse rounded-full bg-surface" />
                  <span className="block h-2.5 w-20 animate-pulse rounded-full bg-surface" />
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : view === "error" ? (
        <Note>
          <p className="text-[13.5px] text-mute">Couldn&apos;t read your activity. Try again in a moment.</p>
          <button type="button" onClick={onRetry} className="btn btn-ghost btn-sm mt-3">
            Try again
          </button>
        </Note>
      ) : items.length === 0 ? (
        <Note>
          <p className="text-[14px] text-foreground">No activity yet</p>
          <p className="mt-1 text-[13.5px] leading-relaxed text-mute">Adds, payments and cash outs show here. Transfers in your public wallet don&apos;t.</p>
        </Note>
      ) : (
        <Rows items={items} network={network} hidden={hidden} when={when} />
      )}
    </section>
  );
}

function Note({ children }: { children: ReactNode }) {
  return <div className="border-t border-line py-6 max-sm:px-5 sm:px-6">{children}</div>;
}

function Rows({ items, network, hidden, when }: { items: readonly SolanaActivityItem[]; network: RingsNetwork; hidden: boolean; when: When }) {
  const [all, setAll] = useState(false);
  const long = items.length > ACTIVITY_SHORT;
  return (
    <>
      <ul id="sol-activity-rows" className={`divide-y divide-line border-t border-line ${all && long ? "max-h-[min(36rem,72vh)] overflow-y-auto" : ""}`}>
        {(all ? items : items.slice(0, ACTIVITY_SHORT)).map((item) => (
          <li key={item.id}>
            <Row item={item} network={network} hidden={hidden} when={when} />
          </li>
        ))}
      </ul>
      {long && (
        <div className="flex min-h-[48px] shrink-0 items-center border-t border-line py-2.5 max-sm:px-5 sm:px-6">
          <button type="button" aria-expanded={all} aria-controls="sol-activity-rows" onClick={() => setAll((v) => !v)} className="btn btn-quiet btn-sm -ml-3 h-10">
            {all ? "Show less" : `View all (${items.length})`}
          </button>
        </div>
      )}
    </>
  );
}

/** What a row says: the verb before the amount, and what is known besides when. */
export function describeSolanaActivity(item: SolanaActivityItem): { verb: string; sub: string | null; icon: "in" | "out" | "vault" } {
  switch (item.kind) {
    case "received":
      return { verb: "Received", sub: null, icon: "in" };
    case "tookBack":
      return { verb: "Took back", sub: "From your claim link", icon: "in" };
    case "paid":
      return { verb: "Paid", sub: null, icon: "out" };
    case "linkSent":
      return { verb: "Sent", sub: "Claim link", icon: "out" };
    case "payroll":
      return { verb: "Paid", sub: `Payroll, ${item.people} ${item.people === 1 ? "person" : "people"}`, icon: "out" };
    case "added":
      return { verb: "Added", sub: null, icon: "vault" };
    case "cashedOut":
      return { verb: "Cashed out", sub: item.to ? `To ${shortSol(item.to)}` : null, icon: "vault" };
  }
}

function Row({ item, network, hidden, when }: { item: SolanaActivityItem; network: RingsNetwork; hidden: boolean; when: When }) {
  const { verb, sub, icon } = describeSolanaActivity(item);
  const amount = (v: bigint) => `${formatSolAmount(v, item.asset.decimals)} ${item.asset.symbol}`;
  const at = when(item.slot);
  const line = [
    sub,
    item.fee !== null && !hidden ? `Fee ${amount(item.fee)}` : null,
    at && (at.exact ? activityTime(at.at) : activityDay(at.at)),
  ].filter(Boolean);
  const chip = item.link?.takenBack ? "Taken back" : item.link?.used ? "Claimed" : null;
  return (
    <a
      href={ringsExplorerTx(item.signature, network)}
      target="_blank"
      rel="noreferrer"
      className="group flex min-h-[60px] items-center gap-3 py-2.5 transition-colors hover:bg-surface/60 max-sm:px-5 sm:px-6"
    >
      <ActivityIcon kind={icon} />
      <div className="min-w-0 flex-1">
        <p className="tnum break-words text-[14px] text-foreground">
          {verb} {hidden ? <SealDots n={4} className="text-foreground/60" /> : amount(item.amount)}
        </p>
        {line.length > 0 && <p className="tnum text-[12.5px] text-mute">{line.join(" · ")}</p>}
      </div>
      {chip && (
        <span className={`inline-flex h-6 shrink-0 items-center rounded-full px-2.5 text-[12px] font-medium ${chip === "Claimed" ? "bg-sealed-soft text-foreground" : "bg-surface text-soft"}`}>
          {chip}
        </span>
      )}
      <span className="shrink-0 text-[12.5px] text-faint transition-colors group-hover:text-foreground">View</span>
    </a>
  );
}
