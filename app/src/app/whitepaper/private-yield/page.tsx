import type { Metadata } from "next";
import Link from "next/link";
import { Footer } from "@/components/Footer";
import { Header } from "@/components/Header";
import { FlowDiagram } from "@/components/docs/FlowDiagram";
import { WhitepaperToc } from "@/components/whitepaper/WhitepaperToc";
import { Columns, Note, Pull, Section, Sub, Terms, type WpSection } from "@/components/whitepaper/WhitepaperParts";
import { X_HANDLE, X_URL } from "@/lib/gloamX";

export const metadata: Metadata = {
  title: "Private yield",
  alternates: { canonical: "/whitepaper/private-yield" },
  description: "A draft paper: how a private balance on Gloam could earn from public lending markets, what still shows, what still needs trust, and what comes after. Not open yet.",
};

const PDF = "/papers/gloam-private-yield-v0.1.pdf";

const S = {
  problem: { id: "problem", n: "01", title: "The problem" },
  thesis: { id: "thesis", n: "02", title: "Thesis: hold the share" },
  rules: { id: "rules", n: "03", title: "Three rules" },
  how: { id: "how-it-works", n: "04", title: "How it works" },
  shows: { id: "what-shows", n: "05", title: "What shows, and what doesn’t" },
  trust: { id: "trust", n: "06", title: "What you still have to trust" },
  tested: { id: "tested", n: "07", title: "What we have tested" },
  cost: { id: "cost", n: "08", title: "What it costs" },
  roadmap: { id: "roadmap", n: "09", title: "Roadmap" },
  status: { id: "status", n: "10", title: "Status" },
} satisfies Record<string, WpSection>;
const SECTIONS: WpSection[] = Object.values(S);

const TRUST = [
  { part: "The Gloam vault", wrong: "A bug in the contract or in the code that checks proofs.", limit: "It can’t be upgraded. Kann Audits reviewed the original vault contracts; the post-quantum verifiers have had internal testing only." },
  { part: "The new contract", wrong: "A bug while dollars become shares, or shares become dollars.", limit: "No owner, and it keeps nothing between transactions. Not reviewed yet." },
  { part: "The lending vault", wrong: "Borrowers don’t pay back and the share loses value. Whoever runs it picks bad markets.", limit: "One large vault to start, chosen for its backing and for how much can leave at once. A cap on how much we let in." },
  { part: "The dollar", wrong: "The issuer can freeze a contract that holds its coin.", limit: "Nothing we can code. Deposits are screened." },
  { part: "Gloam’s relay", wrong: "It refuses, or it is down.", limit: "It can never redirect money, and you can send your own transaction instead." },
];

const TESTED = [
  ["Dollars put in", "$999.90"],
  ["Worth after 30 days", "$1,003.33"],
  ["$250 of it paid to someone", "No coin, amount or person visible"],
  ["They cashed out", "$248.75, after the 0.5% fee"],
  ["Sending someone else’s cash out to a thief", "Refused"],
  ["Cashing out the same note twice", "Refused"],
  ["A cash out stopped halfway", "Finished by the next call, nothing lost"],
];

const ROADMAP = [
  { k: "Live", on: true, v: "Private payments, payroll, claim links, private swaps, proofs and payments for AI agents." },
  { k: "1. Yield", v: "One lending vault on one network. We propose USDC on Base. An outside review comes first, then a capped opening." },
  { k: "2. More that earns", v: "The same contract takes any share that follows the common standard (ERC-4626), so staked coins and other networks can follow without a new design." },
  { k: "3. Borrowing", v: "Harder. A loan has to be watched by others, so it can be closed if its backing falls. The loan would be visible. That it is yours would not." },
  { k: "4. Trading", v: "Perps have the same limit. Positions show on the venue. Nobody can see that the account is yours." },
];

const STATUS = [
  ["Design", "Written, in this paper"],
  ["Contract", "A prototype, tested on a copy of Base"],
  ["Round share amounts and the match warning", "Designed, not built"],
  ["Outside review", "Not started"],
  ["Adding the share to the live vault", "Not started. It is announced on chain and waits three days"],
  ["In the app and the SDK", "Not started"],
];

/** Two columns, what and where it stands. */
function Pairs({ rows, head }: { rows: string[][]; head?: [string, string] }) {
  return (
    <div className="wp-table overflow-x-auto">
      <table className="table-fixed">
        {head && (
          <thead>
            <tr>
              <th>{head[0]}</th>
              <th>{head[1]}</th>
            </tr>
          </thead>
        )}
        <tbody>
          {rows.map(([a, b]) => (
            <tr key={a}>
              <td className="!whitespace-normal">{a}</td>
              <td className="!pr-0">{b}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function PrivateYieldPaperPage() {
  return (
    <div className="relative min-h-screen bg-panel text-foreground">
      <Header />

      <main className="mx-auto max-w-[1240px] px-6">
        <section className="pb-20 pt-14 sm:pb-28 sm:pt-24">
          <p className="text-[14px] text-mute">Paper · The first step of private finance · Version 0.1, public draft · 28 December 2026</p>
          <h1 className="t-display-xl mt-6 max-w-[16ch] text-balance">Private yield.</h1>
          <p className="mt-7 max-w-[46ch] text-pretty text-[19px] leading-relaxed text-soft sm:text-[21px]">
            Dollars that earn while nobody watches them grow. How it works, what still shows, and what comes after.
          </p>
          <div className="mt-10 flex flex-wrap items-center gap-x-7 gap-y-4">
            <a href={PDF} className="btn btn-ink">
              Read the PDF
            </a>
            <Link href="/whitepaper" className="gl-arrowlink">
              The Gloam whitepaper <span aria-hidden>→</span>
            </Link>
          </div>
        </section>

        <div className="border-t border-line pt-16 sm:pt-24 lg:grid lg:grid-cols-[220px_minmax(0,1fr)] lg:gap-x-20">
          <WhitepaperToc sections={SECTIONS} />

          <article className="wp min-w-0 max-w-[720px]">
            <Note>
              A draft of something we want to build. It adds one contract beside the vault, changes nothing inside it, and
              adds one public fact to what a deposit already shows. We tested it on a copy of a live network. It is not open
              yet, and this paper says exactly what is missing. It is not an offer, a promise of a rate or a date, or
              financial advice. Lending can lose money.
            </Note>

            <Section s={S.problem}>
              <p>
                Put dollars into a lending market on a public chain and you publish your own account statement. Anyone can read the
                address, how much went in, on which day, what it has earned, and the day it left.
              </p>
              <p>
                For a person, that is what they own, in public. For a company, it is the runway, the size of the next payroll
                and the day it gets paid.
              </p>
              <p>
                The way around it today is to keep money private and idle, or let it earn in the open. Most people will pick
                the interest, and give up the privacy without noticing.
              </p>
              <Pull>A private balance that can’t earn slowly empties into a public one that can.</Pull>
            </Section>

            <Section s={S.thesis}>
              <p>
                A lending vault gives you a share when you put dollars in. You keep the same number of shares, and each one is
                slowly worth more dollars.
              </p>
              <p>
                <strong>So the private balance should hold the share, not the dollar.</strong> Nothing has to happen on chain
                for it to earn. There is no interest payment to see, no claim to make, and no second step that could be timed
                and matched to you.
              </p>
              <Sub>What someone can do with it</Sub>
              <ul>
                <li>Earn on money that nobody can look up.</li>
                <li>Pay anyone on Gloam from money that is earning, as privately as today.</li>
                <li>Hold a team’s payroll money and let it earn until payday.</li>
              </ul>
            </Section>

            <Section s={S.rules}>
              <Terms
                items={[
                  { term: "The keys stay with you", body: "Only a proof made on your own device can move the money. Gloam can’t spend it, and there is no function for us to take it out." },
                  { term: "One new public fact, named", body: "Earning shows which lending vault was used. If a later version shows more than that, we say so before it opens." },
                  { term: "No promised rate", body: "You get what the lending vault pays that day. It moves every day. A share can also lose value, and section 06 says how." },
                ]}
              />
            </Section>

            <Section s={S.how}>
              <FlowDiagram
                title="From dollars to shares and back"
                steps={[
                  { n: "1", title: "In", body: "One transaction takes your dollars, buys shares of the lending vault and puts them into the Gloam vault as a private note. The amount shows." },
                  { n: "2", title: "Earning", body: "Nothing happens on chain. The note stays as it is, and the share’s price rises." },
                  { n: "3", title: "Paying", body: "The same private payment Gloam makes today. It names no coin, no amount and no person." },
                  { n: "4", title: "Out", body: "One transaction turns the shares back into dollars at the address named in your proof. The amount shows." },
                ]}
              />
              <p>
                Your proof fixes the exact number of shares on the way in, and the address on the way out. Nobody can tell a
                payment in shares from any other payment. If any part of a cash out fails, all of it is undone and the note is
                still yours.
              </p>
            </Section>

            <Section s={S.shows}>
              <Columns
                cols={[
                  {
                    title: "Anyone can see",
                    items: ["That an address put in dollars, how many and when", "Which lending vault they went to", "That dollars left, how many, when and to which address"],
                  },
                  {
                    title: "Nobody can see",
                    tone: "sealed",
                    items: ["Which deposit a cash out came from", "What any person holds, or what it has earned", "Who paid whom inside the vault, in which coin, or how much"],
                  },
                ]}
              />
              <p>Three things can still give someone away. They come from the way the money is used, not from a broken proof.</p>
              <Terms
                items={[
                  { term: "The same odd number twice", body: "Shares are counted to eighteen decimal places. If someone puts in an odd number of shares and later takes out that exact number, the two ends match. The app will buy round numbers of shares, and will warn before a cash out that matches a deposit." },
                  { term: "A small crowd", body: "A payment hides among everything in the Gloam vault. A cash out from yields hides among fewer: the people earning through the same lending vault. That is why we want to open with one lending vault instead of ten. The crowd is small today, and it will be small at the start." },
                  { term: "Bad timing", body: "Money that leaves minutes after it arrived is easy to match. Money that stays is harder to match. Yields help here, because money that earns tends to stay." },
                ]}
              />
              <Note>
                Money already in Gloam: dollars that are private now will be able to become shares without going back to a
                wallet first. It would work like a private swap does today: the amount shows, and whose it is does not.
              </Note>
            </Section>

            <Section s={S.trust}>
              <div className="md:hidden">
                <Terms
                  items={TRUST.map((r) => ({
                    term: r.part,
                    body: (
                      <>
                        {r.wrong}
                        <span className="mt-2 block text-mute">What limits it: {r.limit}</span>
                      </>
                    ),
                  }))}
                />
              </div>
              <div className="wp-table hidden overflow-x-auto md:block">
                <table>
                  <thead>
                    <tr>
                      <th>Part</th>
                      <th>What could go wrong</th>
                      <th>What limits it</th>
                    </tr>
                  </thead>
                  <tbody>
                    {TRUST.map((r) => (
                      <tr key={r.part}>
                        <td>{r.part}</td>
                        <td>{r.wrong}</td>
                        <td>{r.limit}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Sub>If the lending vault has no dollars free</Sub>
              <p>
                Lending vaults lend most of what they hold, so sometimes everyone can’t leave on the same day. Your cash out
                would not go through, the note would stay yours, and you could try again later, pay someone privately with it,
                or take the share itself to your own wallet.
              </p>
              <Sub>If the share loses value</Sub>
              <p>
                Everyone holding it loses the same part, private or not. Gloam does not insure it and nobody else does. This is
                not a bank account.
              </p>
              <Sub>If Gloam disappears</Sub>
              <p>The contracts keep working without us. Anyone holding their own keys can make the proof and send the transaction.</p>
            </Section>

            <Section s={S.tested}>
              <p>
                On 25 December 2026 we ran the whole path on a private copy of Base, against our live vault, its live verifiers
                and a large USDC lending vault that is live there. The proofs were real. No real money moved and nothing was
                deployed.
              </p>
              <Pairs head={["Step", "Result"]} rows={TESTED} />
            </Section>

            <Section s={S.cost}>
              <p>
                Gloam takes nothing when you add money or pay someone, and 0.5% when you cash out. That matters for yields. At
                4.4% a year, what a large USDC lending vault on Base paid on 28 December 2026, it takes about six weeks of
                interest to cover the fee. Money you need back next week should not go in.
              </p>
              <p>
                Whether Gloam keeps a part of the interest is not decided. It will be written here, as a number, before anything
                opens.
              </p>
              <Sub>Others working on this</Sub>
              <p>
                Holding the share instead of the dollar is not our invention. Privacy Pools and Privacy Boost do it too. Ours
                has proofs made on the owner’s own device, built on hashes with no trusted setup, and a vault nobody can
                upgrade, inside an app that already does payments and payroll.
              </p>
            </Section>

            <Section s={S.roadmap}>
              <p>
                We think finance on public chains gets built around a private balance: money rests there, and everything else
                plugs into it. Payments came first, then payroll. Yield is the next step because it asks the least of the
                design: a share is one more thing a note can hold.
              </p>
              <div className="wp-road">
                {ROADMAP.map((r) => (
                  <div key={r.k} className="wp-road-row">
                    <span className={`wp-road-k ${r.on ? "is-on" : ""}`}>{r.k}</span>
                    <p>{r.v}</p>
                  </div>
                ))}
              </div>
              <p>
                Each step ships twice: in Gloam’s own app, and in the SDK, so another app can give its own users a private
                balance that does the same. There are no dates here. A step gets one when its review is done.
              </p>
              <Sub>Not decided yet</Sub>
              <ul>
                <li>Whether money earns by itself, or only when you turn it on.</li>
                <li>Whether Gloam keeps a part of the interest, and how much.</li>
                <li>Which network comes second.</li>
                <li>How large the first cap is.</li>
              </ul>
            </Section>

            <Section s={S.status}>
              <Pairs rows={STATUS} />
              <Pull>What you earn is nobody else’s business. It should stay that way when the money works.</Pull>
              <p>If you hold dollars for a team, run a lending vault or review contracts, we want to hear what is wrong with this.</p>
              <p className="wp-sign">
                gloam.trade · <a href="mailto:hello@gloam.trade">hello@gloam.trade</a> ·{" "}
                <a href={X_URL} target="_blank" rel="noreferrer">
                  {X_HANDLE}
                </a>
              </p>
            </Section>
          </article>
        </div>
      </main>

      <Footer />
    </div>
  );
}
