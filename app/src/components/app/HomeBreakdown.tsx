"use client";

/**
 * Home's breakdown (components/ui/SidePanel: a panel on a computer, a sheet on
 * a phone): the private balance network by network, the ones holding something
 * first, each asset in units and an estimate in dollars, and each network's
 * balances with their receipts. Networks that couldn't be checked, or never
 * were on this device, are listed with Check or Retry (lib/homeOverview).
 *
 * The filter narrows the list to one network and does nothing else: never the
 * wallet's network, never what Pay or Cash out spend from.
 */
import { useState, type ReactNode } from "react";
import { SidePanel } from "@/components/ui/SidePanel";
import { SealDots } from "@/components/ui/SealDots";
import { Select, type SelectOption } from "@/components/ui/Select";
import { Spinner } from "@/components/ui/Spinner";
import { formatUsd, formatUsdCompact } from "@/lib/markets";
import { displayAmount } from "@/lib/amountShort";
import { filterRows, funded, stateText, type OverviewRow } from "@/lib/homeOverview";
import type { ChainFamily } from "@/lib/networks";
import { TokenLogo } from "./TokenLogo";

/** A breakdown row: an overview row with what draws it. */
export type BreakdownRow = OverviewRow & {
  family: ChainFamily;
  /** The network the wallet is on now. */
  shown: boolean;
};

/** One balance (note) on a network other than the one shown, for its receipt. */
export type NoteLine = { id: string; asset: string; symbol: string; decimals: number; amount: bigint; createdAt: number; receipt: string | null };

const ALL = "__all";

export function HomeBreakdown({
  open,
  onClose,
  rows,
  figure,
  coverage,
  hidden,
  now,
  initialFilter = null,
  onCheck,
  onCheckAll,
  notesOf,
  shownBalances,
  shownHasRows,
  leftOut,
}: {
  open: boolean;
  onClose: () => void;
  /** In the breakdown's order (orderRows). */
  rows: BreakdownRow[];
  /** The hero's figure, null while it loads. */
  figure: string | null;
  /** The hero's line about how complete it is. */
  coverage: string;
  hidden: boolean;
  now: number;
  /** A network to open on (the attention line), else every network. */
  initialFilter?: string | null;
  onCheck: (key: string) => void;
  onCheckAll: (() => void) | null;
  /** The balances this device holds on a network, newest first. */
  notesOf: (key: string) => NoteLine[];
  /** The network shown: its balances as the vault list draws them (statuses, Secure it, receipts). */
  shownBalances: ReactNode;
  /** That list has rows (a payment on its way counts, though it holds nothing spendable yet). */
  shownHasRows: boolean;
  /** What else holds a private balance but is not counted here (Solana, Starknet), if any. */
  leftOut: string | null;
}) {
  return (
    <SidePanel
      open={open}
      onClose={onClose}
      title="Private balance"
      closeLabel="Close breakdown"
      sub={
        <>
          <p className="tnum flex h-9 items-center text-[30px] font-light leading-none tracking-[-0.02em] text-foreground">
            {hidden ? (
              <SealDots n={6} dot={9} label="Private balance hidden" />
            ) : figure === null ? (
              <span className="gl-skeleton inline-block h-7 w-36" aria-label="Loading your private balance" />
            ) : (
              figure
            )}
          </p>
          <p className="mt-1.5 text-[13px] text-mute">{coverage}</p>
        </>
      }
    >
      {/* keyed by the filter it opens on, so a new opening starts from it */}
      {open && (
        <BreakdownBody
          key={initialFilter ?? ALL}
          rows={rows}
          hidden={hidden}
          now={now}
          initialFilter={initialFilter}
          onCheck={onCheck}
          onCheckAll={onCheckAll}
          notesOf={notesOf}
          shownBalances={shownBalances}
          shownHasRows={shownHasRows}
          leftOut={leftOut}
        />
      )}
    </SidePanel>
  );
}

function BreakdownBody({
  rows,
  hidden,
  now,
  initialFilter,
  onCheck,
  onCheckAll,
  notesOf,
  shownBalances,
  shownHasRows,
  leftOut,
}: {
  rows: BreakdownRow[];
  hidden: boolean;
  now: number;
  initialFilter: string | null;
  onCheck: (key: string) => void;
  onCheckAll: (() => void) | null;
  notesOf: (key: string) => NoteLine[];
  shownBalances: ReactNode;
  shownHasRows: boolean;
  leftOut: string | null;
}) {
  // opened on one network (the attention line): its balances open with it
  const openFirst = initialFilter !== null;
  const [only, setOnly] = useState<string>(initialFilter ?? ALL);
  const shown = filterRows(rows, only === ALL ? null : only);
  const withMoney = shown.filter(funded);
  const others = shown.filter((r) => !funded(r));
  const options: SelectOption<string>[] = [
    { value: ALL, label: "All networks" },
    ...rows.map((r) => ({
      value: r.key,
      label: r.name,
      icon: <TokenLogo id={r.family} symbol={r.name} size={20} network />,
    })),
  ];

  return (
    <div className="pb-2">
      <Select
        label="Show network"
        value={only}
        onChange={setOnly}
        options={options}
        className="h-10 w-full text-[14px]"
      />
      <p className="mt-2 text-[12.5px] leading-relaxed text-mute">This filter changes the list, not your wallet&apos;s network.</p>

      {withMoney.length > 0 && (
        <ul className="mt-5 space-y-3" aria-label="Networks with a private balance">
          {withMoney.map((r) => (
            <li key={r.key} className="rounded-[16px] border border-line">
              <NetworkHead row={r} hidden={hidden} now={now} onCheck={onCheck} />
              <ul className="border-t border-line px-4 py-1.5">
                {r.line!.assets.map((a) => (
                  <li key={a.asset} className="flex min-h-11 items-center gap-3 py-1.5">
                    <TokenLogo id={a.logoId} symbol={a.symbol} size={24} />
                    <span className="min-w-0 flex-1">
                      <span className="tnum block break-words text-[14px] text-foreground">
                        {hidden ? <SealDots n={4} /> : displayAmount(a.amount, a.decimals)} <span className="text-mute">{a.symbol}</span>
                      </span>
                      {a.inOldVault > 0n && (
                        <span className="tnum block text-[12px] text-mute">
                          {hidden ? "Some" : displayAmount(a.inOldVault, a.decimals)} in the old vault, waiting to move
                        </span>
                      )}
                    </span>
                    <span className="tnum shrink-0 text-right text-[13px] text-mute">
                      {hidden ? (
                        <SealDots n={3} />
                      ) : a.usd != null ? (
                        formatUsd(a.usd)
                      ) : a.pending ? (
                        <span className="gl-skeleton inline-block h-3 w-10 align-middle" aria-label="Loading its price" />
                      ) : (
                        "No dollar price"
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              <Balances count={r.shown ? null : notesOf(r.key).length} label={r.name} defaultOpen={openFirst}>
                {r.shown ? shownBalances : <NoteList notes={notesOf(r.key)} hidden={hidden} />}
              </Balances>
            </li>
          ))}
        </ul>
      )}

      {others.length > 0 && (
        <>
          {(withMoney.length > 0 || onCheckAll) && (
            <div className={`${withMoney.length > 0 ? "mt-6" : "mt-5"} flex min-h-10 items-center justify-between gap-3`}>
              <h3 className="text-[13px] text-mute">{withMoney.length > 0 ? "Other networks" : "Networks"}</h3>
              {onCheckAll && only === ALL && (
                <button
                  type="button"
                  onClick={onCheckAll}
                  className="btn btn-quiet btn-sm -mr-3 h-10 cursor-pointer focus-visible:ring-2 focus-visible:ring-foreground/50"
                >
                  Check all
                </button>
              )}
            </div>
          )}
          <ul className={`${withMoney.length > 0 || onCheckAll ? "mt-1" : "mt-5"} divide-y divide-line rounded-[16px] border border-line`}>
            {others.map((r) => (
              <li key={r.key}>
                <NetworkHead row={r} hidden={hidden} now={now} onCheck={onCheck} />
                {r.shown && shownHasRows && (
                  <Balances count={null} label={r.name} defaultOpen={openFirst}>
                    {shownBalances}
                  </Balances>
                )}
              </li>
            ))}
          </ul>
        </>
      )}

      <div className="mt-6 space-y-2 text-[12.5px] leading-relaxed text-mute">
        {hidden && <p>Amounts are hidden on this screen only. What is public on-chain doesn&apos;t change.</p>}
        <p>Dollar values are estimates from current prices. Pay and Cash out spend from one network at a time.</p>
        {leftOut && <p>{leftOut}</p>}
      </div>
    </div>
  );
}

/** A network's line: its mark and name, how current it is, its total, and Check or Retry where it needs one. */
function NetworkHead({
  row,
  hidden,
  now,
  onCheck,
}: {
  row: BreakdownRow;
  hidden: boolean;
  now: number;
  onCheck: (key: string) => void;
}) {
  const state = row.state;
  const busy = state === "checking" || state === "syncing" || state === null;
  const action = state === "unavailable" ? "Retry" : state === "unchecked" ? "Check" : null;
  const money = funded(row);
  const warn = state === "unavailable";
  return (
    <div className="flex min-h-[60px] items-center gap-3 px-4 py-2.5">
      <TokenLogo id={row.family} symbol={row.name} size={28} network />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[14.5px] text-foreground">{row.name}</p>
        <p className={`flex items-center gap-1.5 text-[12.5px] ${warn ? "text-warn" : "text-mute"}`} aria-live="polite">
          {busy && <Spinner className="h-3 w-3" />}
          {stateText(row, now)}
          {row.shown && <span className="text-faint"> · your wallet&apos;s network</span>}
        </p>
      </div>
      {action ? (
        <button
          type="button"
          onClick={() => onCheck(row.key)}
          aria-label={`${action} ${row.name}`}
          className="btn btn-quiet btn-sm h-10 shrink-0 cursor-pointer bg-surface focus-visible:ring-2 focus-visible:ring-foreground/50"
        >
          {action}
        </button>
      ) : null}
      {(money || (state === "fresh" && !action)) && (
        <span className="tnum shrink-0 text-right text-[14.5px] text-foreground">
          {hidden ? (
            <SealDots n={4} />
          ) : money ? (
            row.line!.pending ? (
              <span className="gl-skeleton inline-block h-4 w-14 align-middle" aria-label="Loading" />
            ) : (
              <NetworkValue usd={row.line!.usd} unpriced={row.line!.unpriced} />
            )
          ) : (
            formatUsd(0)
          )}
        </span>
      )}
    </div>
  );
}

export function NetworkValue({ usd, unpriced }: { usd: number; unpriced: string[] }) {
  if (usd <= 0 && unpriced.length) return <>{unpriced.length === 1 ? unpriced[0] : `${unpriced.length} assets`}</>;
  return <>{formatUsdCompact(usd)}</>;
}

/** A network's balances, folded until asked for. */
function Balances({
  count,
  label,
  defaultOpen = false,
  children,
}: {
  count: number | null;
  label: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  if (count === 0) return null;
  return (
    <div className="border-t border-line">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        aria-label={`${open ? "Hide" : "Show"} balances and receipts on ${label}`}
        className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 px-4 text-left text-[13px] text-soft transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/50"
      >
        <span>
          Balances and receipts
          {count != null && <span className="tnum text-mute"> ({count})</span>}
        </span>
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden
          className={`shrink-0 transition-transform motion-reduce:transition-none ${open ? "rotate-180" : ""}`}
        >
          <path d="M6 9l6 6 6-6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && <div className="border-t border-line">{children}</div>}
    </div>
  );
}

function NoteList({ notes, hidden }: { notes: NoteLine[]; hidden: boolean }) {
  return (
    <ul className="divide-y divide-line">
      {notes.map((n) => (
        <li key={n.id} className="flex min-h-12 items-center gap-3 px-4 py-2">
          <span className="min-w-0 flex-1">
            <span className="tnum block text-[13.5px] text-foreground">
              {hidden ? <SealDots n={4} /> : displayAmount(n.amount, n.decimals)} <span className="text-mute">{n.symbol}</span>
            </span>
            <span className="block text-[12px] text-mute">
              {new Date(n.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
            </span>
          </span>
          {n.receipt && (
            <a
              href={n.receipt}
              target="_blank"
              rel="noreferrer"
              className="inline-flex h-10 shrink-0 cursor-pointer items-center rounded-full px-3 text-[13px] text-mute transition-colors hover:bg-surface hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/50"
            >
              Receipt
            </a>
          )}
        </li>
      ))}
    </ul>
  );
}
