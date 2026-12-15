"use client";

/**
 * Activity on Starknet: what the private account did and what it was paid,
 * newest first, drawn as the other networks' activity list is (ActivityFeed).
 * Rows come from lib/starknetPrivacy/activity: the moves this browser sent
 * (kept sealed here), its claim links and payroll runs, and on mainnet the
 * account's history read with sealed requests (activityHistory). A time, an
 * amount or the other side shows only when one of those says it.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useHideAmounts } from "@/lib/hideAmounts";
import { activityTime, buildActivity, type ActivityItem, type HistoryTx } from "@/lib/starknetPrivacy/activity";
import type { StarknetActivityRecord } from "@/lib/starknetPrivacy/activity";
import type { StarknetHistoryReader } from "@/lib/starknetPrivacy/activityHistory";
import type { PayrollRun } from "@/lib/starknetPrivacy/payroll";
import type { StarknetSentLink } from "@/lib/starknetPrivacy/sentLinks";
import { starknetExplorerTx, type StarknetToken } from "@/lib/starknetPrivacy/config";
import { SealDots } from "@/components/ui/SealDots";
import { shortStark, useStarknet, type StarknetActivityEngine } from "./StarknetAccount";
import { STARKNET_NAME, starkAmount } from "./StarknetParts";

/** Rows shown before View all. */
export const ACTIVITY_SHORT = 5;
/** Paid claim links read for where they stand, at most, each time the list loads. */
const READ_LINKS = 3;

type Local = { records: StarknetActivityRecord[]; links: StarknetSentLink[]; runs: PayrollRun[] };
type Standing = "waiting" | "used" | "not_paid";
type Hist = { phase: "off" | "reading" | "ready" | "error"; txs: readonly HistoryTx[]; done: boolean; more: "idle" | "reading" | "error" };

export function StarknetActivity() {
  const sn = useStarknet();
  if (!sn?.activity || !sn.address || !sn.token) return null;
  return <ActivityList key={sn.address} engine={sn.activity} token={sn.token} self={sn.address} />;
}

/** The list for one account: what the provider's activity engine reads, in its states. */
export function ActivityList({ engine, token, self }: { engine: StarknetActivityEngine; token: StarknetToken; self: string }) {
  const [hidden] = useHideAmounts();
  const [attempt, setAttempt] = useState(0);
  const [local, setLocal] = useState<{ data: Local | null; error: boolean }>({ data: null, error: false });
  const [hist, setHist] = useState<Hist>({ phase: "off", txs: [], done: true, more: "idle" });
  const [standing, setStanding] = useState<Record<string, Standing>>({});
  const reader = useRef<StarknetHistoryReader | null>(null);

  useEffect(() => {
    let live = true;
    const fresh = attempt > 0;
    // A read again (after a move, or Try again) keeps the rows shown until it lands.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the read starting is state the list shows
    setLocal((l) => ({ data: l.data, error: false }));
    void engine
      .local()
      .then((data) => live && setLocal({ data, error: false }))
      .catch(() => live && setLocal({ data: null, error: true }));
    if (!engine.history) {
      setHist({ phase: "off", txs: [], done: true, more: "idle" });
      return;
    }
    setHist((h) => ({ ...h, phase: "reading", more: "idle" }));
    void engine
      .history(fresh)
      .then((r) => {
        if (!live) return;
        reader.current = r;
        setHist({ phase: "ready", txs: [...r.txs], done: r.done, more: "idle" });
      })
      .catch(() => live && setHist({ phase: "error", txs: [], done: true, more: "idle" }));
    return () => {
      live = false;
    };
  }, [engine, attempt]);

  // The history as last read stays in while it is read again.
  const histTxs = hist.phase === "ready" || (hist.phase === "reading" && hist.txs.length > 0) ? hist.txs : null;
  const items = useMemo<ActivityItem[]>(() => {
    if (!local.data && !histTxs) return [];
    return buildActivity({
      self,
      token: token.address,
      records: local.data?.records ?? [],
      links: local.data?.links ?? [],
      runs: local.data?.runs ?? [],
      history: histTxs,
    });
  }, [token, self, local.data, histTxs]);

  // The newest paid claim links: read where each stands now (waiting, or claimed since).
  const toRead = useMemo(
    () =>
      items
        .filter((i) => i.kind === "linkSent" && i.link?.state === "paid" && !i.link.takenBack)
        .slice(0, READ_LINKS)
        .map((i) => i.link!.id)
        .join(","),
    [items]
  );
  useEffect(() => {
    if (!toRead || !local.data) return;
    let live = true;
    for (const id of toRead.split(",")) {
      const l = local.data.links.find((x) => x.id === id);
      if (!l) continue;
      void engine
        .standing(l)
        .then((at) => live && setStanding((m) => ({ ...m, [id]: at })))
        .catch(() => undefined);
    }
    return () => {
      live = false;
    };
  }, [engine, toRead, local.data]);

  const retry = () => setAttempt((n) => n + 1);
  const showOlder = async () => {
    const r = reader.current;
    if (!r || hist.more === "reading") return;
    setHist((h) => ({ ...h, more: "reading" }));
    try {
      await r.more();
      setHist({ phase: "ready", txs: [...r.txs], done: r.done, more: "idle" });
    } catch {
      setHist((h) => ({ ...h, more: "error" }));
    }
  };

  const histOn = engine.history !== null;
  const reading = (!local.data && !local.error) || (histOn && hist.phase === "reading");
  const failed = local.error || hist.phase === "error";
  const view = items.length > 0 ? "list" : reading ? "reading" : failed ? "error" : "empty";

  return (
    <ActivityCard>
      {view === "reading" && (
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
      )}
      {view === "error" && (
        <div className="border-t border-line py-6 max-sm:px-5 sm:px-6">
          <p className="text-[13.5px] text-mute">Couldn&apos;t read your activity. Try again in a moment.</p>
          <button type="button" onClick={retry} className="btn btn-ghost btn-sm mt-3">
            Try again
          </button>
        </div>
      )}
      {view === "empty" && (
        <div className="border-t border-line py-6 max-sm:px-5 sm:px-6">
          <p className="text-[14px] text-foreground">No activity yet</p>
          <p className="mt-1 text-[13.5px] leading-relaxed text-mute">Adds, payments and cash outs show here.</p>
          {!histOn && <p className="mt-1 text-[13.5px] leading-relaxed text-mute">Payments to you aren&apos;t listed on {STARKNET_NAME}.</p>}
        </div>
      )}
      {view === "list" && (
        <ActivityRows
          items={items}
          token={token}
          hidden={hidden}
          standing={standing}
          notice={
            hist.phase === "reading" ? (
              <p role="status" aria-live="polite" className="text-[12.5px] text-mute">
                Reading {STARKNET_NAME}...
              </p>
            ) : hist.phase === "error" ? (
              <Notice text="Payments to you couldn't be read." action="Try again" onAction={retry} />
            ) : local.error ? (
              <Notice text="This browser's record of your moves couldn't be read." action="Try again" onAction={retry} />
            ) : !histOn ? (
              <p className="text-[12.5px] text-mute">Payments to you aren&apos;t listed on {STARKNET_NAME}.</p>
            ) : null
          }
          older={
            histOn && hist.phase === "ready" && !hist.done
              ? { reading: hist.more === "reading", failed: hist.more === "error", onClick: () => void showOlder() }
              : null
          }
        />
      )}
      {(view === "list" || view === "empty") && <KeptHere />}
    </ActivityCard>
  );
}

function ActivityCard({ children }: { children: ReactNode }) {
  return (
    <section className="gl-card flex flex-col overflow-hidden" aria-labelledby="sn-activity-title">
      <header className="shrink-0 pb-3 pt-5 max-sm:px-5 sm:px-6">
        <h2 id="sn-activity-title" className="text-[17px] text-foreground">
          Activity
        </h2>
        <p className="mt-0.5 text-[13px] text-mute">Payments, adds and cash outs on {STARKNET_NAME}</p>
      </header>
      {children}
    </section>
  );
}

/** The one line on where the list's own records live. */
export const KEPT_HERE = "Your moves from this browser are kept here, sealed with your private account.";

function KeptHere() {
  return <p className="border-t border-line py-3 text-[12px] leading-relaxed text-mute max-sm:px-5 sm:px-6">{KEPT_HERE}</p>;
}

function Notice({ text, action, onAction }: { text: string; action: string; onAction: () => void }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <p role="status" className="text-[12.5px] text-mute">
        {text}
      </p>
      <button type="button" onClick={onAction} className="btn btn-ghost btn-sm">
        {action}
      </button>
    </div>
  );
}

/**
 * The rows, the newest few until View all, and what is still being read.
 * Exported for the self-test's render check; the screen uses StarknetActivity.
 */
export function ActivityRows({
  items,
  token,
  hidden,
  standing,
  notice,
  older,
}: {
  items: readonly ActivityItem[];
  token: Pick<StarknetToken, "symbol" | "decimals">;
  hidden: boolean;
  standing: Record<string, Standing>;
  notice: ReactNode;
  older: { reading: boolean; failed: boolean; onClick: () => void } | null;
}) {
  const [all, setAll] = useState(false);
  const long = items.length > ACTIVITY_SHORT;
  const shown = all ? items : items.slice(0, ACTIVITY_SHORT);
  // Older history is offered once every row read so far is on screen.
  const olderButton = older && (all || !long) ? older : null;
  return (
    <>
      <ul id="sn-activity-rows" className={`divide-y divide-line border-t border-line ${all && long ? "max-h-[min(36rem,72vh)] overflow-y-auto" : ""}`}>
        {shown.map((item) => (
          <li key={item.id}>
            <ActivityRow item={item} token={token} hidden={hidden} standing={item.link ? standing[item.link.id] : undefined} />
          </li>
        ))}
      </ul>
      {(long || olderButton || notice) && (
        <div className="flex min-h-[48px] shrink-0 flex-col gap-2 border-t border-line py-2.5 max-sm:px-5 sm:px-6">
          {notice}
          {(long || olderButton) && (
            <div className="flex flex-wrap items-center gap-2">
              {long && (
                <button type="button" aria-expanded={all} aria-controls="sn-activity-rows" onClick={() => setAll((v) => !v)} className="btn btn-quiet btn-sm -ml-3 h-10">
                  {all ? "Show less" : `View all (${items.length})`}
                </button>
              )}
              {olderButton && (
                <button type="button" onClick={olderButton.onClick} disabled={olderButton.reading} aria-busy={olderButton.reading || undefined} className="btn btn-ghost btn-sm">
                  {olderButton.reading ? "Reading older..." : olderButton.failed ? "Couldn't read older ones. Try again" : "Show older"}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** What a row says: the verb before the amount, and the line under it. */
export function describeActivity(item: ActivityItem): { verb: string; sub: string | null; icon: "in" | "out" | "vault" } {
  const who = item.counterparty ? shortStark(item.counterparty) : null;
  switch (item.kind) {
    case "received":
      return { verb: "Received", sub: who ? `From ${who}` : null, icon: "in" };
    case "claimed":
      return { verb: "Claimed", sub: "From a claim link", icon: "in" };
    case "tookBack":
      return { verb: "Took back", sub: "From your claim link", icon: "in" };
    case "paid":
      return { verb: "Paid", sub: who ? `To ${who}` : null, icon: "out" };
    case "linkSent":
      return { verb: "Sent", sub: item.link?.name ? `Claim link for ${item.link.name}` : "Claim link", icon: "out" };
    case "payroll":
      return { verb: "Paid", sub: `Payroll, ${item.people} ${item.people === 1 ? "person" : "people"}`, icon: "out" };
    case "added":
      return { verb: "Added", sub: item.chain ? `From ${item.chain}` : "From your Starknet account", icon: "vault" };
    case "cashedOut":
      return { verb: "Cashed out", sub: who ? (item.chain ? `To ${who} on ${item.chain}` : `To ${who}`) : item.chain ? `To ${item.chain}` : null, icon: "vault" };
    case "opened":
      return { verb: "Opened your private account", sub: null, icon: "vault" };
  }
}

/** Where a claim link stands, as a chip: taken back, claimed, or waiting once read. Nothing until something says. */
export function linkChip(item: ActivityItem, read?: Standing): string | null {
  if (!item.link) return null;
  if (item.link.takenBack) return "Taken back";
  if (item.link.state === "used" || read === "used") return "Claimed";
  if (read === "waiting") return "Waiting";
  return null;
}

function ActivityRow({ item, token, hidden, standing }: { item: ActivityItem; token: Pick<StarknetToken, "symbol" | "decimals">; hidden: boolean; standing?: Standing }) {
  const { verb, sub, icon } = describeActivity(item);
  const href = item.txHash ? starknetExplorerTx(item.txHash) : null;
  const when = item.at !== null ? activityTime(item.at) : null;
  const line = [sub, when].filter(Boolean).join(" · ");
  const chip = linkChip(item, standing);
  const body = (
    <>
      <RowIcon kind={icon} />
      <div className="min-w-0 flex-1">
        <p className="tnum break-words text-[14px] text-foreground">
          {verb}
          {item.amount !== null && (
            <>
              {" "}
              {hidden ? <SealDots n={4} className="text-foreground/60" /> : `${starkAmount(item.amount, token)} ${token.symbol}`}
            </>
          )}
        </p>
        {line && <p className="tnum text-[12.5px] text-mute">{line}</p>}
      </div>
      {chip && (
        <span className={`inline-flex h-6 shrink-0 items-center rounded-full px-2.5 text-[12px] font-medium ${chip === "Claimed" ? "bg-sealed-soft text-foreground" : "bg-surface text-soft"}`}>
          {chip}
        </span>
      )}
      {href && <span className="shrink-0 text-[12.5px] text-faint transition-colors group-hover:text-foreground">View</span>}
    </>
  );
  const row = "flex min-h-[60px] items-center gap-3 py-2.5 max-sm:px-5 sm:px-6";
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" className={`group ${row} transition-colors hover:bg-surface/60`}>
      {body}
    </a>
  ) : (
    <div className={row}>{body}</div>
  );
}

function RowIcon({ kind }: { kind: "out" | "in" | "vault" }) {
  return (
    <span aria-hidden className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface text-foreground">
      <svg width="15" height="15" viewBox="0 0 24 24" fill="none">
        {kind === "vault" ? (
          <>
            <rect x="4.5" y="6" width="15" height="12.5" rx="2.75" stroke="currentColor" strokeWidth="1.6" />
            <circle cx="12" cy="12.25" r="2.4" stroke="currentColor" strokeWidth="1.6" />
          </>
        ) : kind === "out" ? (
          <path d="M7 17L17 7M9 7h8v8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        ) : (
          <path d="M17 7L7 17M15 17H7V9" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        )}
      </svg>
    </span>
  );
}
