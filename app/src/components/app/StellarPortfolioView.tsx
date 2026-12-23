"use client";

/**
 * Portfolio on Stellar, drawn as the other networks' Portfolio is: payments
 * waiting to be accepted, the private balance with its moves, the account's
 * activity, and the private address to share. Before the private account is
 * open, the open-your-account card (StellarGate).
 */
import { BALANCE_UNREAD } from "@/lib/balanceWords";
import { useHideAmounts } from "@/lib/hideAmounts";
import { SealedField } from "@/components/ui/SealedField";
import { SealDots } from "@/components/ui/SealDots";
import { AmountToggle } from "@/components/ui/AmountToggle";
import { FitText } from "@/components/ui/FitText";
import { BalanceActions, HeroFigure, LockIcon } from "./PortfolioView";
import { useStellar } from "./StellarAccount";
import { StellarActivity } from "./StellarActivity";
import { StellarLastAdd } from "./StellarLastAdd";
import { StellarClaimWaiting } from "./StellarLinks";
import { StellarError, StellarGate, StellarPrivacyNote, stellarAmount } from "./StellarParts";
import { StellarIncoming, StellarTag } from "./StellarVault";

export function StellarPortfolioView() {
  const st = useStellar();
  const [hidden] = useHideAmounts();
  if (!st) return null;
  if (!st.tag) return <StellarGate lead={<StellarClaimWaiting />} />;
  const { privateBalance } = st;
  const hasPrivate = (privateBalance ?? 0n) > 0n;
  const refreshing = st.task?.kind === "refresh";
  // A read that failed never shows as an empty balance.
  const unread = privateBalance === null && !refreshing && st.error?.kind === "refresh";
  const line = unread
    ? BALANCE_UNREAD
    : hidden && hasPrivate
      ? "Amounts hidden on this screen. Tap the eye to show them."
      : privateBalance === null || refreshing
        ? "Reading your private balance"
        : hasPrivate
          ? "Read and decrypted on this device."
          : "Nothing here yet. Add money privately and only you will see this number.";

  return (
    <div className="space-y-5">
      <StellarClaimWaiting />
      <StellarLastAdd />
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
          <StellarActivity />
        </div>
        <div className="min-w-0 lg:col-span-4">
          <StellarTag tag={st.tag} className="bg-panel" />
          <StellarPrivacyNote className="mt-4 px-1" />
        </div>
      </div>
    </div>
  );
}
