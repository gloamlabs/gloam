"use client";

import { useMemo, useState } from "react";
import { shortAddress } from "@/lib/chain";
import { displayAmount } from "@/lib/amountShort";
import { useAppAccount } from "@/lib/demo";
import { useNetwork } from "./NetworkProvider";
import { useActivity } from "@/hooks/useActivity";
import { activityVaults, activityView } from "@/lib/walletActivity";
import { SIGN_IN_WORDS } from "@/lib/embeddedWallet";
import { useHideAmounts } from "@/lib/hideAmounts";
import { SealDots } from "@/components/ui/SealDots";

const PAGE_SIZE = 5;

/** A bare mark for the row's direction: no tile behind it. */
function DirIcon({ kind }: { kind: "out" | "in" | "vault" }) {
  return (
    <span aria-hidden className="grid h-9 w-6 shrink-0 place-items-center text-mute">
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

function Chevron({ dir }: { dir: "left" | "right" }) {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden>
      <path
        d={dir === "left" ? "M14.5 6l-6 6 6 6" : "M9.5 6l6 6-6 6"}
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function Header({ onViewAll }: { onViewAll?: () => void }) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-3 px-5 pb-2 pt-4 sm:px-6">
      <div className="min-w-0">
        <h2 className="text-[15px] text-foreground">Public activity</h2>
        <p className="text-[12.5px] text-mute">What the explorer shows about you</p>
      </div>
      {onViewAll && (
        <button
          type="button"
          onClick={onViewAll}
          aria-haspopup="dialog"
          className="btn btn-quiet btn-sm -mr-3 h-10 shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-foreground/50"
        >
          View all
        </button>
      )}
    </div>
  );
}

/**
 * The wallet's public transfers on the network it is on. On Home it is short:
 * `limit` rows and View all (`onViewAll`, which opens the whole list). `bare`:
 * the whole list, paged, without its card, for a panel that has its own title.
 * Amounts follow the eye (lib/hideAmounts) like every other figure on screen.
 */
export function ActivityFeed({ limit, onViewAll, bare = false }: { limit?: number; onViewAll?: () => void; bare?: boolean } = {}) {
  const [hidden] = useHideAmounts();
  const { address, isConnected } = useAppAccount();
  const { network } = useNetwork();
  // The payments pools (mainnet, Base Sepolia) read the wallet's transfers from the chain.
  const activity = useActivity(address, network.paymentsPool ? network.chainId : undefined);
  const { data, isFetching, refetch: retry, showOlder } = activity;
  const view = activityView(activity);
  const scope = data?.scope;
  const readError = activity.isError
    ? "Couldn’t update activity"
    : scope?.stalled
      ? "Some blocks could not be read"
      : null;
  const pct = scope && scope.progress > 0 && scope.progress < 1 ? ` ${Math.floor(scope.progress * 100)}%` : "";
  const days = scope?.days ?? 7;
  const lastDays = days === 1 ? "the last day" : `the last ${days} days`;
  const txs = useMemo(() => data?.txs ?? [], [data]);
  const vaults = useMemo(() => activityVaults(network).map((v) => v.toLowerCase()), [network]);
  const pageCount = Math.max(1, Math.ceil(txs.length / PAGE_SIZE));

  // The page belongs to one address on one chain: it resets when the address changes and is
  // clamped when the list shrinks (derived, so no effect has to correct it).
  const { chainId } = network;
  const [pageState, setPageState] = useState({ address, chainId, page: 0 });
  const page =
    pageState.address === address && pageState.chainId === chainId ? Math.min(pageState.page, pageCount - 1) : 0;
  const setPage = (next: (p: number) => number) =>
    setPageState({ address, chainId, page: next(page) });

  const short = limit != null;
  const pageTxs = useMemo(() => {
    if (limit != null) return txs.slice(0, limit);
    const start = page * PAGE_SIZE;
    return txs.slice(start, start + PAGE_SIZE);
  }, [txs, page, limit]);
  // the card on Home is flat: a fine edge, no shadow
  const frame = bare
    ? "flex flex-col"
    : `flex flex-col overflow-hidden rounded-[18px] border border-line bg-panel ${short ? "" : "max-h-[min(30rem,72vh)] lg:sticky lg:top-6"}`;
  const pad = bare ? "" : "max-sm:px-5 sm:px-6";
  const line = bare ? "" : "border-t border-line";

  if (!isConnected || !address) {
    return (
      <div className={frame}>
        {!bare && <Header />}
        <p className={`${line} ${pad} py-5 text-[13.5px] leading-relaxed text-mute`}>
          {SIGN_IN_WORDS} to see what the public can see. Private payments never show up here.
        </p>
      </div>
    );
  }

  return (
    <div className={frame}>
      {!bare && <Header onViewAll={view === "list" && onViewAll ? onViewAll : undefined} />}

      {view === "reading" && (
        <div className={line}>
          <p role="status" aria-live="polite" className={`tnum ${pad} pt-3 text-[12.5px] text-mute`}>
            Reading {network.label}...{pct}
          </p>
          <ul aria-hidden>
            {[0, 1, 2].map((i) => (
              <li key={i} className={`flex min-h-[56px] items-center gap-3 ${pad}`}>
                <span className="h-6 w-6 shrink-0 animate-pulse rounded-full bg-surface motion-reduce:animate-none" />
                <span className="flex-1 space-y-2">
                  <span className="block h-3 w-32 animate-pulse rounded-full bg-surface motion-reduce:animate-none" />
                  <span className="block h-2.5 w-20 animate-pulse rounded-full bg-surface motion-reduce:animate-none" />
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {view === "error" && (
        <div className={`${line} ${pad} py-5`}>
          <p className="text-[13.5px] text-mute">
            Could not read your history{scope || network.paymentsPool ? ` from ${network.label}` : ""}. Try again in a moment.
          </p>
          {retry && (
            <button type="button" onClick={retry} disabled={isFetching} className="btn btn-ghost btn-sm mt-3">
              {isFetching ? "Trying again..." : "Try again"}
            </button>
          )}
        </div>
      )}
      {(view === "empty" || view === "empty-window") && (
        <div className={`${line} ${pad} py-5`}>
          <p className="text-[14px] text-foreground">
            {view === "empty-window" ? `No public transfers in ${lastDays}` : "Nothing public yet"}
          </p>
          <p className="mt-1 text-[13.5px] leading-relaxed text-mute">
            Private adds, sends and proofs stay off this list by design.
          </p>
          {view === "empty-window" && showOlder && (
            <button type="button" onClick={showOlder} disabled={isFetching} className="btn btn-ghost btn-sm mt-3">
              Show older
            </button>
          )}
        </div>
      )}

      {view === "list" && (
        <>
          <ul className={`min-h-0 flex-1 divide-y divide-line ${bare ? "" : "overflow-y-auto"} ${line}`}>
            {pageTxs.map((tx) => {
              const out = tx.from.toLowerCase() === address.toLowerCase();
              let raw = BigInt(0);
              try {
                raw = BigInt(tx.valueWei);
              } catch {
                /* not a number: the row reads as no amount */
              }
              // two places, cut down, like every amount (lib/amountShort)
              const eth = displayAmount(raw, tx.token ? tx.token.decimals : 18);
              const zero = raw === BigInt(0);
              const sym = tx.token?.symbol ?? network.primaryAsset.symbol;
              const counterparty = out ? tx.to : tx.from;
              // the network's vault, or the one it moved from (lib/pqVaults)
              const isVault = vaults.includes(counterparty?.toLowerCase() ?? "");
              // Human-readable label, not raw call metadata.
              const verb = tx.token && isVault ? (out ? "Added" : "Cashed out") : out ? "Sent" : "Received";
              const title = tx.ok === false ? (
                "Transaction failed"
              ) : !zero ? (
                hidden ? (
                  <>
                    {verb} <SealDots n={3} /> {sym}
                  </>
                ) : (
                  `${verb} ${eth} ${sym}`
                )
              ) : isVault ? (
                "Vault transaction"
              ) : out ? (
                "Payment"
              ) : (
                "Received"
              );
              const who = isVault
                ? "Gloam vault"
                : shortAddress(counterparty, 4);
              return (
                <li key={tx.id ?? tx.hash}>
                  <a
                    href={network.explorerTx(tx.hash)}
                    target="_blank"
                    rel="noreferrer"
                    className={`group flex min-h-[56px] cursor-pointer items-center gap-3 ${pad} py-2 transition-colors hover:bg-surface/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-foreground/50`}
                  >
                    <DirIcon kind={isVault ? "vault" : out ? "out" : "in"} />
                    <div className="min-w-0 flex-1">
                      <p className="tnum [overflow-wrap:anywhere] text-[14px] text-foreground">{title}</p>
                      <p className="tnum truncate text-[12.5px] text-mute">
                        {out ? "To" : "From"} {who}
                      </p>
                    </div>
                    <span className="shrink-0 text-[12.5px] text-faint transition-colors group-hover:text-foreground">
                      View
                    </span>
                  </a>
                </li>
              );
            })}
          </ul>

          {(readError || (!short && scope && (scope.reading || !scope.complete))) && (
            <div className={`flex min-h-[48px] shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-line ${pad} py-1.5`}>
              <p role="status" aria-live="polite" className="tnum text-[12.5px] text-mute">
                {readError ?? (scope?.reading ? `Reading older blocks...${pct}` : `Showing ${lastDays}`)}
              </p>
              {readError && retry ? (
                <button type="button" onClick={retry} disabled={isFetching} className="btn btn-ghost btn-sm">
                  Try again
                </button>
              ) : !scope?.reading && showOlder ? (
                <button type="button" onClick={showOlder} disabled={isFetching} className="btn btn-ghost btn-sm">
                  Show older
                </button>
              ) : null}
            </div>
          )}

          {!short && pageCount > 1 && (
            <div className={`flex shrink-0 items-center justify-between gap-2 border-t border-line ${bare ? "" : "px-3"} py-2`}>
              <button
                type="button"
                disabled={page <= 0}
                onClick={() => setPage((p) => Math.max(0, p - 1))}
                className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-foreground transition-colors hover:bg-surface disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
                aria-label="Previous page"
              >
                <Chevron dir="left" />
              </button>
              <p aria-live="polite" className="tnum min-w-0 text-center text-[12.5px] text-mute">
                {page + 1} of {pageCount}
                <span className="text-faint">
                  {" "}
                  · {txs.length} {txs.length === 1 ? "transaction" : "transactions"}
                </span>
              </p>
              <button
                type="button"
                disabled={page >= pageCount - 1}
                onClick={() => setPage((p) => Math.min(pageCount - 1, p + 1))}
                className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-foreground transition-colors hover:bg-surface disabled:cursor-not-allowed disabled:opacity-35 disabled:hover:bg-transparent"
                aria-label="Next page"
              >
                <Chevron dir="right" />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
