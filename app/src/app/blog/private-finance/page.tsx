import type { Metadata } from "next";
import Link from "next/link";
import { ArticleLayout } from "@/components/blog/ArticleLayout";
import { X_HANDLE } from "@/lib/gloamX";
import { SITE_MAINNET_COUNT } from "@/lib/siteMainnets";

const title = "From private money to private finance";
const description =
  "Gloam started by making payments private. Next, the same private balance should earn, borrow and trade. Yield comes first.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/blog/private-finance" },
  authors: [{ name: "Duke", url: "https://x.com/dukedotsol" }],
  openGraph: {
    title,
    description,
    url: "/blog/private-finance",
    siteName: "Gloam",
    type: "article",
    publishedTime: "2026-12-28",
    authors: ["https://x.com/dukedotsol"],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    site: X_HANDLE,
    creator: "@dukedotsol",
  },
};

const GLANCE = [
  { k: "Live", v: "Pay, payroll, swap" },
  { k: "Next", v: "Yield" },
  { k: "Planned", v: "Borrow, trade" },
  { k: "First market", v: "USDC on Base, proposed" },
];

export default function PrivateFinancePost() {
  return (
    <ArticleLayout
      slug="private-finance"
      lede={
        <p>
          Gloam started with one job: pay someone without showing the whole world who, or how
          much. That works today on {SITE_MAINNET_COUNT}. The next job is bigger. The private
          balance you pay from should also earn, borrow and trade, and we&apos;re starting with
          yield.
        </p>
      }
      facts={GLANCE}
      sources={{
        title: "Read more",
        items: [
          { label: "The Gloam whitepaper: private finance on public chains", href: "/whitepaper" },
          { label: "Private yield: the design, the tests and the risks", href: "/whitepaper/private-yield" },
          { label: "What stays private on Gloam today", href: "/docs/privacy-model" },
        ],
      }}
      actions={
        <>
          <Link href="/whitepaper/private-yield" className="btn btn-ink">
            Read the yield paper
          </Link>
          <Link href="/whitepaper" className="btn btn-quiet">
            The whitepaper
          </Link>
        </>
      }
    >
      <h2>A safe isn&apos;t enough</h2>
      <p>
        Most privacy tools do one thing. They hide your money, and then your money sits there.
        That&apos;s a safe, and people don&apos;t keep much in a safe.
      </p>
      <p>
        It makes the privacy weaker too. A private payment hides among all the other money around
        it. When people take their money out to put it to work somewhere public, that crowd gets
        smaller for whoever stays.
      </p>
      <blockquote>
        Privacy lasts when people have a reason to leave their money where it&apos;s private.
      </blockquote>

      <h2>What changes, and what doesn&apos;t</h2>
      <p>
        Nothing changes about the money you hold today. Private payments, payroll, claim links,
        swaps, proofs and payments by AI agents all keep working the way they do. You still hold
        your own keys, and nobody at Gloam can move your money.
      </p>
      <p>
        What changes is what the balance is for. Until now it was for paying. From here on
        we&apos;re building it as the place your money rests, with everything else plugged into it.
      </p>
      <ul>
        <li>
          <strong>Pay.</strong> Live. Who paid, who was paid and how much all stay private.
        </li>
        <li>
          <strong>Swap.</strong> Live. Both coins and both amounts show. Who swapped doesn&apos;t.
        </li>
        <li>
          <strong>Earn.</strong> Next. Money going in and out shows, and so does the lending vault
          it went to. Who is earning, and how much they hold, doesn&apos;t.
        </li>
        <li>
          <strong>Borrow.</strong> Planned. The loan shows, so it can be closed if what backs it
          falls. Whose loan it is doesn&apos;t.
        </li>
        <li>
          <strong>Trade.</strong> Planned. Positions show on the venue where they trade. Whose
          account it is doesn&apos;t.
        </li>
      </ul>

      <h2>We hide the person, not the market</h2>
      <p>
        A lending market has to be open. Anyone should be able to check what was lent and what
        backs it. If we hid that, we&apos;d be asking you to trust numbers nobody can see.
      </p>
      <p>
        So we leave the market as it is, and take out the line that leads from it back to you.
        For borrowing and trading that&apos;s a smaller promise than a private payment makes.
        We&apos;d rather say so now than have you find out later.
      </p>

      <h2>Why yield comes first</h2>
      <p>
        When you put dollars into a lending vault, you get shares. You keep the same number of
        shares, and each one is slowly worth more. If your private balance holds the share, nothing
        has to happen on chain for it to earn. There&apos;s no interest payment to see and nothing
        to claim. Paying someone out of it looks like any other private payment on Gloam.
      </p>
      <p>
        On 25 December we ran the whole path on a private copy of Base, against our live vault and
        a large USDC lending vault. We put in $999.90. After 30 days it was worth $1,003.33. We paid
        $250 of it to someone, and nothing on chain said who, how much or in which coin. They cashed
        out $248.75, after our 0.5% fee. It was a test, and no real money moved.
      </p>

      <h2>What has to happen before it opens</h2>
      <p>
        Yield isn&apos;t open, and we don&apos;t have a date to give you. People outside Gloam have
        to review the new contract first. Then it opens small, with a cap: one lending vault on one
        network. We propose USDC on Base.
      </p>
      <p>
        Lending can lose money, and Gloam won&apos;t insure it. The rate moves every day, so we
        won&apos;t promise one. And because cashing out costs 0.5%, money you need back next week
        shouldn&apos;t go in.
      </p>
      <p>
        Two things aren&apos;t decided yet: whether money earns by itself or only when you turn it
        on, and whether Gloam keeps a part of the interest. We&apos;ll write both answers down
        before anything opens.
      </p>

      <h2>If you build on Gloam</h2>
      <p>
        We plan to ship each step in our own app and in the SDK. A wallet, a payroll tool or an
        agent that uses Gloam for private payments will be able to give its own users a private
        balance that earns.
      </p>

      <h2>Tell us what&apos;s wrong with it</h2>
      <p>
        Both papers are drafts, and we published them early on purpose. If you hold dollars for a
        team, run a lending vault or review contracts, write to{" "}
        <a href="mailto:hello@gloam.trade">hello@gloam.trade</a>.
      </p>
      <p>Your salary is nobody else&apos;s business. Neither are your savings.</p>
    </ArticleLayout>
  );
}
