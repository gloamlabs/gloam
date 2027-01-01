import { X_HANDLE } from "@/lib/gloamX";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { AppLink } from "@/components/AppLink";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { PaydayRecord } from "@/components/landing/PaydayRecord";
import { PayrollLive } from "@/components/landing/PayrollLive";
import { ArrowUpRight } from "@/components/ui/ArrowUpRight";
import { FlowField } from "@/components/ui/FlowField";
import { SealedField } from "@/components/ui/SealedField";
import { XrayForm } from "@/components/xray/XrayForm";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { vaultNetworkNames } from "@/lib/stellarLive";
import { getNetwork } from "@/lib/networks";
import { PAYROLL_MAX_ROWS } from "@/lib/payroll";
import { PQ_MAINNET } from "@/lib/proofSystemCopy";

const description =
  "Pay your team in USDC and other stablecoins without publishing anyone's salary. Upload one list, pay everyone from a private balance, and prove the total when someone needs it.";

export const metadata: Metadata = {
  title: "Private stablecoin payroll",
  description,
  alternates: { canonical: "/payroll" },
  openGraph: { title: "Pay your team without publishing their salaries", description, url: "/payroll", siteName: "Gloam", type: "website" },
  twitter: { card: "summary_large_image", title: "Pay your team without publishing their salaries", description, site: X_HANDLE },
};

/**
 * /payroll: the page that sells payroll (the guide is /docs/payroll, the tool
 * is /app/payroll). One idea per screen and one button: the promise, the same
 * payday read by a stranger before and after, the run itself, a look at the
 * wallet the visitor pays from today, and the questions a team asks before
 * moving a salary. What stays public is said here, not only in the docs.
 */

const link = "text-soft underline decoration-line-strong underline-offset-4 transition-colors hover:text-foreground";

const QUESTIONS: { q: string; a: ReactNode }[] = [
  {
    q: "What does it cost?",
    a: (
      <>
        The network cost of sending the run. You see it before you pay, and it comes out of your private balance. It
        includes about 20% in case the network&apos;s price moves. Someone who cashes out to a normal wallet pays{" "}
        {CASH_OUT_FEE_PERCENT}.
      </>
    ),
  },
  {
    q: "What can people still see?",
    a: (
      <>
        The amount you add to your private balance, and any amount a person later cashes out. The payments in between
        show no names and no amounts. Someone who cashes out their exact pay on payday can still be matched to it, so it
        helps to wait or to take out a different amount.{" "}
        <Link href="/docs/privacy-model" className={link}>
          What stays private
        </Link>
      </>
    ),
  },
  {
    q: "Does my team need Gloam first?",
    a: (
      <>
        No. Leave the address blank and that person gets a claim link. When they claim it, the money moves into a
        balance only they hold.
      </>
    ),
  },
  {
    q: "What do I give my accountant?",
    a: (
      <>
        A journal entry for QuickBooks or Xero, made in your browser. If someone needs proof, show them what a run of up
        to 32 payments paid in total without showing who got what.{" "}
        <Link href="/docs/proofs#payroll-total" className={link}>
          Payroll total proof
        </Link>
      </>
    ),
  },
  {
    q: "Can Gloam touch the money?",
    a: (
      <>
        No. You hold the keys, and the vault has no admin withdraw. Kann Audits reviewed the{" "}
        {PQ_MAINNET ? "original vault contracts" : "vault contracts"} and found no Critical, High or Medium issues
        {PQ_MAINNET ? "; the post-quantum verifiers came later and have had no outside review yet" : ""}.{" "}
        <Link href="/security" className={link}>
          Read the report
        </Link>
      </>
    ),
  },
];

/** Base's vault on its explorer, so a visitor can look for a salary there themselves. */
function vaultOnExplorer(): string | null {
  const base = getNetwork("base-mainnet");
  return base?.pool ? base.explorerAddress(base.pool) : null;
}

export default function PayrollPage() {
  const vault = vaultOnExplorer();
  return (
    <div className="relative min-h-screen bg-panel text-foreground">
      <Header />

      <main>
        <section className="mx-auto max-w-[1400px] px-4 pt-3 sm:px-7 sm:pt-6">
          <div className="gl-panel flex min-h-[max(520px,calc(100svh-8rem))] flex-col justify-end px-5 pb-8 pt-24 sm:px-10 sm:pb-10 lg:min-h-[620px] lg:px-14 lg:pb-14">
            <FlowField />
            <div className="relative z-10 max-w-[820px]">
              <h1 className="t-display-xl">Pay your team without publishing their salaries</h1>
              <p className="mt-6 max-w-[46ch] text-[18px] leading-[1.55] text-soft">
                Upload one list and pay everyone in USDC or another stablecoin. Nobody can look up who earns what.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
                <AppLink href="/app/payroll" className="btn btn-ink btn-lg">
                  Run payroll
                </AppLink>
                <a href="#record" className="gl-arrowlink">
                  See what a stranger sees <span aria-hidden>↓</span>
                </a>
              </div>
            </div>
          </div>
        </section>

        <section id="record" aria-labelledby="record-title" className="mx-auto max-w-[1400px] scroll-mt-20 px-4 pt-20 sm:px-7 sm:pt-32">
          <h2 id="record-title" className="t-display-l max-w-[18ch]">
            The same payday, read by a stranger
          </h2>
          <div className="mt-10 sm:mt-14">
            <PaydayRecord />
          </div>
          <div className="mt-6 flex flex-wrap items-baseline justify-between gap-x-8 gap-y-3 text-[14px] text-mute">
            <p>Example payday.</p>
            {vault && (
              <a href={vault} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 text-soft transition-colors hover:text-foreground">
                Look for a salary in the real vault on Base <ArrowUpRight />
              </a>
            )}
          </div>
        </section>

        <section aria-labelledby="run-title" className="mx-auto max-w-[1400px] px-4 pt-20 sm:px-7 sm:pt-32">
          <div className="grid gap-3 lg:grid-cols-2">
            <div className="flex flex-col justify-center py-4 sm:pr-10 lg:py-12">
              <h2 id="run-title" className="t-display-l max-w-[14ch]">
                One list in, everyone paid
              </h2>
              <p className="mt-5 max-w-[44ch] text-[17px] leading-[1.6] text-mute sm:text-[18px]">
                Drop in a CSV, or the file you export from Deel, Gusto, Rippling, Remote or Request Finance. Up to{" "}
                {PAYROLL_MAX_ROWS} people per run.
              </p>
              <Link href="/docs/payroll" className="gl-arrowlink mt-8 self-start">
                How payroll works <span aria-hidden>→</span>
              </Link>
            </div>
            <div className="gl-panel flex min-h-[500px] items-center justify-center px-4 py-10 sm:px-10">
              <SealedField drift />
              <PayrollLive />
            </div>
          </div>
        </section>

        <section aria-labelledby="xray-title" className="mx-auto max-w-[1400px] px-4 pt-20 sm:px-7 sm:pt-32">
          <div className="gl-panel bg-surface px-5 py-14 sm:px-12 sm:py-20">
            <div className="mx-auto max-w-[720px] text-center">
              <h2 id="xray-title" className="t-display-l">
                Which wallet do you pay people from today?
              </h2>
              <p className="mx-auto mt-5 max-w-[44ch] text-[17px] leading-[1.6] text-mute sm:text-[18px]">
                Paste it and see everything anyone can already read about it.
              </p>
              <XrayForm className="mt-10 text-left" />
            </div>
          </div>
        </section>

        <section aria-labelledby="questions-title" className="mx-auto max-w-[1400px] px-4 pt-20 sm:px-7 sm:pt-32">
          <h2 id="questions-title" className="t-display-l max-w-[16ch]">
            Before your first run
          </h2>
          <dl className="mt-10 divide-y divide-line border-y border-line sm:mt-14">
            {QUESTIONS.map(({ q, a }) => (
              <div key={q} className="grid gap-3 py-7 sm:py-9 lg:grid-cols-[1fr_1.3fr] lg:gap-16">
                <dt className="text-[20px] leading-snug tracking-[-0.01em] sm:text-[22px]">{q}</dt>
                <dd className="max-w-[60ch] text-[16px] leading-relaxed text-mute">{a}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="mx-auto max-w-[1400px] px-4 pb-20 pt-20 sm:px-7 sm:pb-28 sm:pt-32">
          <div className="flex flex-col gap-8 lg:flex-row lg:items-end lg:justify-between">
            <div>
              <h2 className="t-display-l max-w-[16ch]">Keep the next payday private</h2>
              <p className="mt-5 max-w-[52ch] text-[15px] leading-relaxed text-mute">
                Live on {vaultNetworkNames()}. Some assets have deposit limits, shown before you sign.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
              <AppLink href="/app/payroll" className="btn btn-ink btn-lg">
                Run payroll
              </AppLink>
              <a href="mailto:hello@gloam.trade" className={`text-[15px] ${link}`}>
                hello@gloam.trade
              </a>
            </div>
          </div>
        </section>
      </main>

      <Footer />
    </div>
  );
}
