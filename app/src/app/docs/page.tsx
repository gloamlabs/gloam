import type { Metadata } from "next";
import Link from "next/link";
import { AppLink } from "@/components/AppLink";
import { DocsLayout } from "@/components/DocsLayout";
import { PoolPicture } from "@/components/docs/FlowDiagram";
import { joinNames, liveMainnetNames } from "@/lib/mainnet";
import { SITE_MAINNET_NAMES } from "@/lib/siteMainnets";
import { liveSwapMainnets, swapsPausedForMove } from "@/lib/vaultSwap";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { SHOW_TESTNETS } from "@/lib/showTestnets";
import { MAINNET_PROOFS_SENTENCE, PQ_MAINNET } from "@/lib/proofSystemCopy";
import { RINGS_PRIVACY_NOTE, SOLANA_NAME, SOLANA_RINGS_ENABLED, ringsAssets } from "@/lib/solanaRings/config";
import { STARKNET_ENABLED } from "@/lib/starknetPrivacy/config";
import { STELLAR_PRIVACY_NOTE } from "@gloamtrade/sdk";
import { STELLAR_LIVE } from "@/lib/stellarLive";
import { STARKNET_DOCS_NAME, STARKNET_DOCS_NOTE } from "./starknet/starknetDocs";

const MAINNETS = liveMainnetNames();

export const metadata: Metadata = {
  title: "Docs",
  description: `Gloam docs: Private Finance on Public Chains, on ${SITE_MAINNET_NAMES}. What it does, how to use it, how to build on it, and what stays public.`,
};

export default function DocsOverviewPage() {
  return (
    <DocsLayout
      title="Docs"
      lede="Gloam is Private Finance on Public Chains. These pages are for people who use it, developers who build on it, and anyone checking how it works."
    >
      <h2 id="what">What Gloam does</h2>
      <p>
        On a public chain, anyone can read who you pay and how much. Gloam gives
        you a private balance instead. Add money once, then pay people, run
        payroll and swap from it, and cash out to any wallet. When someone needs to check
        a payment or a balance, you can prove that one fact to them.
      </p>
      <p>
        Proofs are made on your device, and only you hold the keys to your
        balance. Adding money and cashing out are public. What happens in between
        is not: see <Link href="/docs/privacy-model">what stays private</Link>.
      </p>

      <PoolPicture title="One picture" />

      <h2 id="try">Try it in two minutes</h2>
      <ol>
        <li>
          Open <AppLink href="/app">the app</AppLink>, connect a wallet and pick a
          network.
        </li>
        <li>
          <AppLink href="/app/vault?tab=shield">Add privately</AppLink>: move a
          small amount into your private balance.
        </li>
        <li>
          <AppLink href="/app/vault?tab=move">Pay</AppLink> a Gloam address, or{" "}
          <AppLink href="/app/vault?tab=move&mode=cashout">cash out</AppLink> to any
          wallet.
        </li>
      </ol>
      <p>
        Adding money directly and paying privately are free. Cashing out costs{" "}
        {CASH_OUT_FEE_PERCENT}.
        {/* the testnet guide only while people see the testnets (lib/showTestnets) */}
        {SHOW_TESTNETS && (
          <>
            {" "}To practice with test funds first, follow the{" "}
            <Link href="/docs/testnet">testnet guide</Link>.
          </>
        )}
      </p>

      <h2 id="networks">Where it runs</h2>
      <p>
        Gloam&apos;s EVM vaults are on <strong>{MAINNETS}</strong>. {MAINNET_PROOFS_SENTENCE}{" "}
        Assets, limits and addresses are on <Link href="/docs/chain">Networks</Link>.
      </p>
      {SOLANA_RINGS_ENABLED && (
        <p>
          Gloam is on <strong>{SOLANA_NAME}</strong> too, through Helius Privacy
          Rings. {RINGS_PRIVACY_NOTE} See <Link href="/docs/chain#solana">{SOLANA_NAME}</Link>.
        </p>
      )}
      {STARKNET_ENABLED && (
        <p>
          Gloam is on <strong>{STARKNET_DOCS_NAME}</strong> too, through
          Starknet&apos;s own privacy pool. {STARKNET_DOCS_NOTE} See{" "}
          <Link href="/docs/starknet">{STARKNET_DOCS_NAME}</Link>.
        </p>
      )}
      {STELLAR_LIVE && (
        <p>
          Gloam is on <strong>Stellar</strong> too, with its own vault there. {STELLAR_PRIVACY_NOTE} See{" "}
          <Link href="/docs/stellar">Stellar</Link>.
        </p>
      )}

      <h2 id="status">What works today</h2>
      <ul>
        <li>
          <Link href="/docs/private-pay">Private payments</Link> to a Gloam address,
          a name or a claim link, and payment requests by link or QR
        </li>
        <li>
          <Link href="/docs/payroll">Private payroll</Link> from a list, once or on a
          schedule
        </li>
        {!swapsPausedForMove() && (
          <li>
            <Link href="/docs/private-swaps">Private swaps</Link> on {liveSwapMainnets()}:
            who swapped is hidden, the tokens and amounts are public
          </li>
        )}
        <li>
          <Link href="/docs/proofs">Proofs</Link> of a balance, of funds, of a payment
          or of a payroll total, checked by anyone at <Link href="/verify">/verify</Link>
        </li>
        <li>
          <Link href="/docs/agents">Agent payments</Link> through the MCP server and the
          SDK, under spending limits you set
        </li>
        {SOLANA_RINGS_ENABLED && (
          <li>
            <AppLink href="/app/solana">{SOLANA_NAME}</AppLink>: add, pay, run payroll
            and cash out {joinNames(ringsAssets().map((a) => a.symbol))}, with the
            token and the amount of each private payment hidden
          </li>
        )}
      </ul>

      <h2 id="not-yet">What is not open yet</h2>
      <ul>
        <li>
          <strong>Private yield.</strong> Designed, and tested on a copy of a live
          network. It is not open. Read the{" "}
          <Link href="/whitepaper/private-yield">draft paper</Link>.
        </li>
        <li>
          <strong>Private borrowing and trading.</strong> Planned. See the{" "}
          <Link href="/whitepaper">whitepaper</Link>.
        </li>
        {swapsPausedForMove() ? (
          <li>
            <strong>Private swaps</strong> are paused while balances move to the
            post-quantum vaults.
          </li>
        ) : (
          SHOW_TESTNETS && (
            <li>
              <strong>Private swaps on the testnets.</strong> They run on mainnet only.
            </li>
          )
        )}
      </ul>

      <h2 id="before">Before you use real money</h2>
      <p>
        Kann Audits reviewed the original vault contracts (
        <Link href="/security">report, 1 November 2026</Link>) and found no
        Critical, High or Medium issues.{" "}
        {PQ_MAINNET
          ? "The post-quantum parts came later and have had internal testing only. "
          : ""}
        What was reviewed, what was not, and what you still have to trust is on{" "}
        <Link href="/docs/threat-model">Security and trust</Link>.
      </p>

      <h2 id="build">Building on Gloam</h2>
      <ul>
        <li>
          <Link href="/docs/quickstart">Quickstart</Link>: a private balance from code,
          in about ten minutes
        </li>
        <li>
          <Link href="/docs/integrate">Agent kits and x402</Link>: private payments for a
          kit, a marketplace or a Virtuals agent
        </li>
        <li>
          <Link href="/docs/partners">Partner API</Link>: one key, your own fee, and the
          volume you bring in counted to you
        </li>
      </ul>
    </DocsLayout>
  );
}
