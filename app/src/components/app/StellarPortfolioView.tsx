"use client";

/**
 * Portfolio on Stellar, drawn as the other networks' Portfolio is: payments
 * waiting to be accepted, the private balance with its moves, the account's
 * activity, and the private address to share. Before the private account is
 * open, the open-your-account card (StellarGate).
 */
import { useEffect, useState } from "react";
import { useHideAmounts } from "@/lib/hideAmounts";
import { SealedField } from "@/components/ui/SealedField";
import { SealDots } from "@/components/ui/SealDots";
import { AmountToggle } from "@/components/ui/AmountToggle";
import { FitText } from "@/components/ui/FitText";
import { STELLAR_APP, currentVault } from "@/lib/stellarPrivate/deployment";
import type { Activity } from "@/lib/stellarPrivate/keys";
import { BalanceActions, HeroFigure, LockIcon } from "./PortfolioView";
import { ActivityIcon } from "./ActivityIcon";
import { STELLAR_TOKEN, useStellar } from "./StellarAccount";
import { StellarError, StellarGate, StellarPrivacyNote, stellarAmount } from "./StellarParts";
import { StellarIncoming, StellarTag } from "./StellarVault";

export function StellarPortfolioView() {
  const st = useStellar();
  const [hidden] = useHideAmounts();
  if (!st) return null;
  if (!st.tag) return <StellarGate />;
  const { privateBalance } = st;
  const hasPrivate = (privateBalance ?? 0n) > 0n;
  const refreshing = st.task?.kind === "refresh";
  // A read that failed never shows as an empty balance.
  const unread = privateBalance === null && !refreshing && st.error?.kind === "refresh";
  const line = unread
    ? "Your balance couldn't be read just now. Your money is safe."
    : hidden && hasPrivate
      ? "Amounts hidden on this screen. Tap the eye to show them."
      : privateBalance === null || refreshing
        ? "Reading your private balance"
        : hasPrivate
          ? "Read and decrypted on this device."
          : "Nothing here yet. Add money privately and only you will see this number.";

  return (
    <div className="space-y-5">
      <StellarIncoming />
      <section className="gl-card relative overflow-hidden">
        <SealedField tone="soft" />
        <div className="relative z-[1] max-sm:p-6 sm:p-8 lg:p-10">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="text-[14px] text-soft">Private balance</span>
              <span className="inline-flex h-6 items-center gap-1.5 rounded-full bg-sealed-soft px-2.5 text-[12px] font-medium text-sealed">
                <LockIcon />
                Only you
              </span>
            </div>
            <div className="-mr-2 flex items-center gap-0.5">
              <AmountToggle />
              <button
                type="button"
                onClick={() => !st.task && void st.refresh()}
                aria-busy={refreshing || undefined}
                aria-label="Refresh balances"
                title="Refresh balances"
                className="grid h-10 w-10 place-items-center rounded-full text-mute transition-colors hover:bg-surface hover:text-foreground"
              >
                <svg aria-hidden width="15" height="15" viewBox="0 0 24 24" fill="none" className={refreshing ? "animate-spin motion-reduce:animate-none" : undefined}>
                  <path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4.5h-4.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </button>
            </div>
          </div>

          <FitText min={28} className="tnum mt-8 font-light leading-none tracking-[-0.03em] text-foreground max-sm:text-[52px] sm:text-[72px] lg:mt-10">
            {unread ? (
              <span className="text-mute">...</span>
            ) : privateBalance === null ? (
              <span className="gl-skeleton inline-block h-[0.85em] w-[min(14rem,60%)] align-baseline" aria-label="Loading your private balance" />
            ) : hidden ? (
              <SealDots n={7} dot={14} label="Private balance hidden" className="h-[1em]" />
            ) : (
              <HeroFigure text={`$${stellarAmount(privateBalance)}`} />
            )}
          </FitText>
          <p className="mt-4 max-w-[64ch] text-[15px] leading-relaxed text-mute">{line}</p>
          <StellarError kind="refresh" className="mt-4" />
          <BalanceActions />
        </div>
      </section>

      <div className="grid gap-5 lg:grid-cols-12">
        <div className="min-w-0 lg:col-span-8">
          <StellarActivity rows={st.activity} hidden={hidden} />
        </div>
        <div className="min-w-0 lg:col-span-4">
          <StellarTag tag={st.tag} className="bg-panel" />
          <StellarPrivacyNote className="mt-4 px-1" />
        </div>
      </div>
    </div>
  );
}

const SHORT = 6;
const WORDS: Record<Activity["label"], { title: string; icon: Parameters<typeof ActivityIcon>[0]["kind"]; sign: string }> = {
  Shielded: { title: "Added", icon: "vault", sign: "+" },
  Received: { title: "Received", icon: "in", sign: "+" },
  Sent: { title: "Paid", icon: "out", sign: "-" },
  "Cashed out": { title: "Cashed out", icon: "out", sign: "-" },
};

/** What this account did and was paid, newest first, by day (lib/stellarPrivate/ledgerTime). */
function StellarActivity({ rows, hidden }: { rows: readonly Activity[] | null; hidden: boolean }) {
  const [all, setAll] = useState(false);
  const [day, setDay] = useState<((ledger: number) => string | null) | null>(null);
  const count = rows?.length ?? 0;
  useEffect(() => {
    const vault = STELLAR_APP ? currentVault(STELLAR_APP) : null;
    if (!count || !vault) return;
    let live = true;
    void import("@/lib/stellarPrivate/ledgerTime")
      .then(async ({ ledgerClock, dayText }) => {
        const clock = await ledgerClock(vault);
        if (!live) return;
        setDay(() => (ledger: number) => {
          const at = clock(ledger);
          return at === null ? null : dayText(at);
        });
      })
      .catch(() => {
        /* the list shows without days */
      });
    return () => {
      live = false;
    };
  }, [count]);

  return (
    <section className="gl-card overflow-hidden">
      <header className="flex items-center justify-between gap-3 px-5 pb-3 pt-5 sm:px-6">
        <h2 className="text-[17px] text-foreground">Activity</h2>
        {count > SHORT && (
          <button type="button" onClick={() => setAll((v) => !v)} className="btn btn-quiet btn-sm h-10 text-mute">
            {all ? "Show less" : "View all"}
          </button>
        )}
      </header>
      {rows === null ? (
        <div className="space-y-3 border-t border-line px-5 py-5 sm:px-6" aria-busy="true">
          <div className="gl-skeleton h-9 rounded-xl" />
          <div className="gl-skeleton h-9 rounded-xl" />
        </div>
      ) : count === 0 ? (
        <p className="border-t border-line px-5 py-6 text-[14px] text-mute sm:px-6">Nothing yet. What you add, pay and receive shows here, only to you.</p>
      ) : (
        <ul className="divide-y divide-line border-t border-line">
          {rows.slice(0, all ? undefined : SHORT).map((a, i) => {
            const w = WORDS[a.label];
            const back = a.status === "taken back";
            const note = back ? "Taken back by its sender" : a.status === "open" ? "Waiting for you to accept" : (day?.(a.ledger) ?? null);
            return (
              <li key={`${a.ledger}-${a.label}-${i}`} className="flex min-h-[64px] items-center gap-3 px-5 py-3 sm:px-6">
                <ActivityIcon kind={w.icon} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] text-foreground">{a.payroll ? "Payroll" : w.title}</span>
                  {note && <span className="block truncate text-[12.5px] text-mute">{note}</span>}
                </span>
                <span className={`tnum shrink-0 text-[14px] ${back ? "text-mute line-through" : "text-foreground"}`}>
                  {hidden ? <SealDots n={4} className="text-foreground/60" /> : `${back ? "" : w.sign}${stellarAmount(a.amount)} ${STELLAR_TOKEN.symbol}`}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
