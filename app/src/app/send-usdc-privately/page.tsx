import { X_HANDLE } from "@/lib/gloamX";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { STARKNET_DOCS_NAME } from "@/app/docs/starknet/starknetDocs";
import { AppLink } from "@/components/AppLink";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { SealStream } from "@/components/landing/SealStream";
import { FlowField } from "@/components/ui/FlowField";
import { XrayForm } from "@/components/xray/XrayForm";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { joinNames } from "@/lib/mainnet";
import { allNetworks } from "@/lib/networks";
import { PQ_MAINNET } from "@/lib/proofSystemCopy";
import { RINGS_PRIVACY_NOTE, SOLANA_NAME, SOLANA_RINGS_ENABLED } from "@/lib/solanaRings/config";
import { STARKNET_ENABLED } from "@/lib/starknetPrivacy/config";
import { STELLAR_LIVE } from "@/lib/stellarLive";
import { shieldTokensFor } from "@/lib/tokens";
import { SendFilm } from "./SendFilm";

const title = "How to send USDC privately";
const description =
  "Add USDC to a private balance, then pay from it. The payment shows no sender, no receiver and no amount, and the person you pay cannot look up what else you hold. What it costs, what still shows, and the other ways to do it.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/send-usdc-privately" },
  openGraph: { title, description, url: "/send-usdc-privately", siteName: "Gloam", type: "article" },
  twitter: { card: "summary_large_image", title, description, site: X_HANDLE },
};

/**
 * /send-usdc-privately: one question people search for, answered in the first
 * two lines, then shown, then compared with the other ways to do it. It says
 * what stays public and what each way costs, because the people who land here
 * have not chosen Gloam yet. When a fee, a network or a limit changes, this
 * page changes with it (CHECKED).
 */

/** The day the facts on this page were last read against the app and the contracts. */
const CHECKED = "25 December 2026";

/** The film, for search engines that show videos in their results. */
const FILM = {
  "@context": "https://schema.org",
  "@type": "VideoObject",
  name: title,
  description: "Why paying from a normal wallet shows the other person everything in it, and the two steps that stop it.",
  thumbnailUrl: "https://www.gloam.trade/media/send-usdc-privately.jpg",
  contentUrl: "https://www.gloam.trade/media/send-usdc-privately.mp4",
  uploadDate: "2026-12-25T08:00:00+01:00",
  duration: "PT17S",
};

const link = "text-soft underline decoration-line-strong underline-offset-4 transition-colors hover:text-foreground";

/** The mainnets whose vault takes USDC, by the name of the USDC there. */
function usdcNetworks(symbol: "USDC" | "USDC.e"): string[] {
  return allNetworks()
    .filter((n) => !n.testnet && n.status === "live" && n.pool && shieldTokensFor(n.chainId).some((t) => t.symbol === symbol))
    .map((n) => n.label);
}

const STEPS: { title: string; body: ReactNode }[] = [
  {
    title: "Add USDC",
    body: "Connect a wallet and move some USDC into your private balance. This step is public: the amount and your wallet show, as in any transfer.",
  },
  {
    title: "Pay from the private balance",
    body: "Send to a Gloam address or a @name. If they have neither, make a claim link and send it to them like a message.",
  },
  {
    title: "They keep it private, or cash out",
    body: "The money lands in a balance only they hold. They can pay someone else from it, or move it to any wallet.",
  },
];

const WAYS: { way: string; sees: string; amount: string; knows: string }[] = [
  { way: "Straight from your wallet", sees: "Yes, everything in that wallet, from then on", amount: "Public", knows: "Everyone" },
  { way: "Withdraw from an exchange to them", sees: "No, they see the exchange", amount: "Public", knows: "The exchange" },
  { way: "A new wallet for each payment", sees: "Not at first, but the transfer that funded it leads back to you", amount: "Public", knows: "Anyone who follows it" },
  { way: "Gloam", sees: "No", amount: "Hidden", knows: "You and the person you paid" },
];

function questions(): { q: string; a: ReactNode }[] {
  const usdc = usdcNetworks("USDC");
  const bridged = usdcNetworks("USDC.e");
  return [
    {
      q: "What does it cost?",
      a: (
        <>
          A private payment is free, and Gloam pays its network fee. You pay the network&apos;s own fee when you add
          money. Moving money out to a normal wallet costs {CASH_OUT_FEE_PERCENT}.
        </>
      ),
    },
    {
      q: "Can I send to a normal wallet?",
      a: (
        <>
          Yes. Press Cash out and paste their address. Your own wallet does not show. Their wallet and the amount do, as
          the money is back on the public record.
        </>
      ),
    },
    {
      q: "What can people still see?",
      a: (
        <>
          What you add and what you cash out. Adding 500 USDC and cashing out 500 USDC a minute later is easy to match,
          so leave some time between them, or use different amounts.{" "}
          <Link href="/docs/privacy-model" className={link}>
            What stays private
          </Link>
        </>
      ),
    },
    {
      q: "Which networks?",
      a: (
        <>
          USDC on {joinNames(usdc)}
          {bridged.length > 0 ? `, and USDC.e on ${joinNames(bridged)}` : ""}.
          {STELLAR_LIVE ? " USDC on Stellar too, in Gloam's own vault there." : ""}
          {SOLANA_RINGS_ENABLED || STARKNET_ENABLED
            ? ` Also ${joinNames([...(SOLANA_RINGS_ENABLED ? [SOLANA_NAME] : []), ...(STARKNET_ENABLED ? [STARKNET_DOCS_NAME] : [])])}, on each network's own private pool.`
            : ""}
          {SOLANA_RINGS_ENABLED ? ` ${RINGS_PRIVACY_NOTE}` : ""}
        </>
      ),
    },
    {
      q: "Who holds the money?",
      a: (
        <>
          You do. Only your keys can move it, and the vault has no admin withdraw. Kann Audits reviewed the{" "}
          {PQ_MAINNET ? "original vault contracts" : "vault contracts"} and found no Critical, High or Medium issues
          {PQ_MAINNET ? "; the post-quantum verifiers came later and have had no outside review yet" : ""}.{" "}
          <Link href="/security" className={link}>
            Read the report
          </Link>
        </>
      ),
    },
    {
      q: "What if I need to prove a payment?",
      a: (
        <>
          Make a proof and give it to the one person who asked. It shows that payment and nothing else you did.{" "}
          <Link href="/docs/proofs" className={link}>
            Proofs
          </Link>
        </>
      ),
    },
  ];
}

export default function SendUsdcPrivatelyPage() {
  return (
    <div className="relative min-h-screen bg-panel text-foreground">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(FILM) }} />
      <Header />

      <main>
        <section className="mx-auto max-w-[1400px] px-4 pt-3 sm:px-7 sm:pt-6">
          <div className="gl-panel flex min-h-[max(500px,calc(100svh-12rem))] flex-col justify-end px-5 pb-8 pt-24 sm:px-10 sm:pb-10 lg:min-h-[560px] lg:px-14 lg:pb-14">
            <FlowField />
            <div className="relative z-10 max-w-[820px]">
              <h1 className="t-display-xl">{title}</h1>
              <p className="mt-6 max-w-[52ch] text-[18px] leading-[1.55] text-soft">
                Add it to a private balance, then pay from there. Nobody sees who paid, who got paid or how much, and the
                person you pay cannot look up what else you hold.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
                <AppLink href="/app/vault?tab=move" className="btn btn-ink btn-lg">
                  Send privately
                </AppLink>
                <a href="#ways" className="gl-arrowlink">
                  Compare the other ways <span aria-hidden>↓</span>
                </a>
              </div>
            </div>
          </div>
        </section>

        <section aria-label="What a payment shows" className="pt-16 sm:pt-24">
          <SealStream />
          <div className="mx-auto mt-6 flex max-w-[900px] justify-between gap-6 px-6 text-[13px] text-mute sm:px-24">
            <span>What a payment normally shows</span>
            <span className="text-right">The same payments with Gloam</span>
          </div>
        </section>

        <section aria-labelledby="steps-title" className="mx-auto max-w-[1400px] px-4 pt-20 sm:px-7 sm:pt-32">
          <h2 id="steps-title" className="t-display-l">
            Three steps
          </h2>
          <div className="mt-10 sm:mt-14">
            <SendFilm />
          </div>
          <ol className="mt-10 grid gap-10 sm:mt-14 sm:grid-cols-3">
            {STEPS.map((s) => (
              <li key={s.title} className="border-t border-foreground pt-5">
                <p className="text-[20px] leading-snug tracking-[-0.01em]">{s.title}</p>
                <p className="mt-3 max-w-[42ch] text-[15px] leading-relaxed text-mute">{s.body}</p>
              </li>
            ))}
          </ol>
        </section>

        <section id="ways" aria-labelledby="ways-title" className="mx-auto max-w-[1400px] scroll-mt-20 px-4 pt-20 sm:px-7 sm:pt-32">
          <h2 id="ways-title" className="t-display-l max-w-[16ch]">
            The ways people do it
          </h2>
          <div className="mt-10 overflow-x-auto sm:mt-14">
            <table className="w-full min-w-[760px] border-y border-line text-left text-[16px]">
              <thead>
                <tr className="border-b border-line text-[14px] text-mute">
                  <th scope="col" className="py-4 pr-6 font-normal">
                    How you send
                  </th>
                  <th scope="col" className="py-4 pr-6 font-normal">
                    Can they see your balance?
                  </th>
                  <th scope="col" className="py-4 pr-6 font-normal">
                    Amount
                  </th>
                  <th scope="col" className="py-4 font-normal">
                    Who knows you paid them
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {WAYS.map((w) => (
                  <tr key={w.way} className="align-top">
                    <th scope="row" className="py-5 pr-6 font-normal">
                      {w.way}
                    </th>
                    <td className="max-w-[32ch] py-5 pr-6 text-soft">{w.sees}</td>
                    <td className="py-5 pr-6 text-soft">{w.amount}</td>
                    <td className="max-w-[26ch] py-5 text-soft">{w.knows}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-6 max-w-[70ch] text-[14px] leading-relaxed text-mute">
            If you already keep money on an exchange and don&apos;t mind it knowing, a withdrawal straight to them is the
            quickest way to keep your wallet out of it. Other private payment apps exist too:{" "}
            <Link href="/docs/compare" className={link}>
              how Gloam compares
            </Link>
            .
          </p>
        </section>

        <section aria-labelledby="xray-title" className="mx-auto max-w-[1400px] px-4 pt-20 sm:px-7 sm:pt-32">
          <div className="gl-panel bg-surface px-5 py-14 sm:px-12 sm:py-20">
            <div className="mx-auto max-w-[720px] text-center">
              <h2 id="xray-title" className="t-display-l">
                See what they see now
              </h2>
              <p className="mx-auto mt-5 max-w-[44ch] text-[17px] leading-[1.6] text-mute sm:text-[18px]">
                Paste the wallet you would have sent from.
              </p>
              <XrayForm className="mt-10 text-left" />
            </div>
          </div>
        </section>

        <section aria-labelledby="questions-title" className="mx-auto max-w-[1400px] px-4 pb-20 pt-20 sm:px-7 sm:pb-28 sm:pt-32">
          <h2 id="questions-title" className="t-display-l">
            Before you send
          </h2>
          <dl className="mt-10 divide-y divide-line border-y border-line sm:mt-14">
            {questions().map(({ q, a }) => (
              <div key={q} className="grid gap-3 py-7 sm:py-9 lg:grid-cols-[1fr_1.3fr] lg:gap-16">
                <dt className="text-[20px] leading-snug tracking-[-0.01em] sm:text-[22px]">{q}</dt>
                <dd className="max-w-[60ch] text-[16px] leading-relaxed text-mute">{a}</dd>
              </div>
            ))}
          </dl>
          <div className="mt-12 flex flex-wrap items-center justify-between gap-x-8 gap-y-5">
            <AppLink href="/app/vault?tab=move" className="btn btn-ink btn-lg">
              Send privately
            </AppLink>
            <p className="text-[14px] text-mute">Checked {CHECKED}. Some assets have deposit limits, shown before you sign.</p>
          </div>
        </section>
      </main>

      <Footer />
    </div>
  );
}
