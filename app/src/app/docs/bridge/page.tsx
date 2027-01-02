import type { Metadata } from "next";
import { ELYSIUM_ENABLED } from "@/lib/elysium";
import { BNB_ENABLED } from "@/lib/bnb";
import { ARC_ENABLED } from "@/lib/arc";
import { ARBITRUM_ENABLED } from "@/lib/arbitrum";
import Link from "next/link";
import { AppLink } from "@/components/AppLink";
import { DocsLayout } from "@/components/DocsLayout";
import { BRIDGE_MAX_USD, BRIDGE_MIN_USD, ETHEREUM_PRIVATE_MIN_USD, EXPENSIVE_ROUTE_MIN_USD, EXPENSIVE_ROUTE_SHARE } from "@/lib/bridge";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { NEAR_IN_ENABLED, NEAR_OUT_ENABLED } from "@/lib/nearIntents";

export const metadata: Metadata = {
  title: "Money in and out across chains",
  description:
    "Pay into Gloam from Bitcoin, Solana, Tron or 22 EVM chains through Relay, or cash out to another chain. What lands where, what it costs and what is public.",
};

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;

/** "a, b and c" */
const listed = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`);
/** "a, b or c" */
const listedOr = (items: string[]) => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} or ${items[items.length - 1]}`);

/** The chains NEAR Intents reaches a vault on (lib/nearIntents NEAR_VAULT_ASSETS). */
const NEAR_ON = listed(["Robinhood Chain", "Base", "Ethereum", ...(BNB_ENABLED ? ["BNB Chain"] : [])]);

/** What the bridge lands as on each chain that has one. */
const LANDS = listed([
  "USDG on Robinhood Chain",
  `USDC on Tempo, Base${ELYSIUM_ENABLED ? ", Ethereum and Elysium" : " and Ethereum"}`,
  ...(BNB_ENABLED ? ["USDT on BNB Chain"] : []),
  ...(ARC_ENABLED ? ["USDC on Arc"] : []),
  ...(ARBITRUM_ENABLED ? ["USDC on Arbitrum One"] : []),
]);

/** Where a cash out can leave for another chain (lib/cashOutCrossChain CROSS_CHAIN_SOURCES). */
const XCHAIN_FROM = listedOr(["Robinhood Chain", "Base", "Ethereum", ...(BNB_ENABLED ? ["BNB Chain"] : []), ...(ELYSIUM_ENABLED ? ["Elysium (USDC)"] : []), ...(ARC_ENABLED ? ["Arc"] : []), ...(ARBITRUM_ENABLED ? ["Arbitrum One (USDC, USDT0)"] : [])]);

export default function DocsBridgePage() {
  return (
    <DocsLayout
      title="Money in and out across chains"
      lede={`How to add money that sits on another chain, and how to cash out to one. ${NEAR_IN_ENABLED ? "Relay or NEAR Intents moves" : "Relay moves"} the money, and you see every fee before you send.`}
      glance={[
        { label: "From", value: "Bitcoin, Solana, Tron, 22 EVM" },
        { label: "Lands as", value: BNB_ENABLED ? "USDG, USDC or USDT" : "USDG or USDC" },
        { label: "Per bridge", value: `${usd(BRIDGE_MIN_USD)} to ${usd(BRIDGE_MAX_USD)}` },
        { label: "Run by", value: NEAR_IN_ENABLED ? "Relay or NEAR Intents" : "Relay" },
      ]}
    >
      <p>
        Open <AppLink href="/app/vault?tab=shield">Add</AppLink> and pick the chain you are
        paying from. The money lands as {LANDS}.
      </p>

      <h2 id="one-step">From a Solana or EVM wallet: one step</h2>
      <p>
        Leave <strong>Land in private balance</strong> on and confirm in your wallet. Relay
        makes the private deposit when the money arrives. If it can&apos;t, the money goes
        to your wallet on the destination chain, and you add it from there. This works from
        Ethereum, Base, Arbitrum, BNB Chain and 18 more EVM chains.
      </p>
      <p>
        On Ethereum this starts at {ETHEREUM_PRIVATE_MIN_USD} of the stablecoin, because
        the deposit costs about $2 in gas. On the other networks it costs cents.
      </p>

      <h2 id="deposit-address">From Bitcoin, Tron or an exchange: two steps</h2>
      <p>
        You get a one-time address and send to it. The money arrives in your wallet on
        Robinhood Chain,{BNB_ENABLED ? " Tempo, Base, Ethereum or BNB Chain" : " Tempo, Base or Ethereum"}, and you
        add it privately with one more tap. Bitcoin usually takes 10 to 30 minutes to
        confirm. From Bitcoin, Solana or Tron you also give a refund address, and a failed
        transfer goes back there.
      </p>

      {NEAR_IN_ENABLED && (
        <>
          <h2 id="near-intents">From ZEC, NEAR and other coins: two steps</h2>
          <p>
            On {NEAR_ON} there is a second route, through NEAR Intents. It takes ZEC, BTC,
            SOL, NEAR, LTC and DOGE, USDC on Solana and NEAR, and USDT on Tron. You send the
            coin to a one-time address, it lands in your wallet as the vault&apos;s
            stablecoin, and you add it privately.
          </p>
          <p>
            Send the exact amount before the time shown. Too little, too late, or a fill
            under the minimum, and it goes back to the refund address you gave, less the
            network fee. If the price improves while it fills, NEAR Intents may keep part of
            the difference.
          </p>
          <p>
            This route shows more than Relay&apos;s. Anyone with the deposit address can look
            up the amount, the wallet it lands in and the refund address
            {NEAR_OUT_ENABLED ? ", for a cash out too" : ""}.
          </p>
        </>
      )}

      <h2 id="costs">What it costs</h2>
      <p>
        {NEAR_IN_ENABLED ? "Relay or NEAR Intents" : "Relay"} charges for the route, and Gloam can add up to 1%, shown on its own line. You
        see what you pay, the least that will arrive and every fee before you send. A
        transfer that would land under that minimum is refunded.
      </p>
      <p>
        If a route would cost over {Math.round(EXPENSIVE_ROUTE_SHARE * 100)}% of what you pay
        (and at least {usd(EXPENSIVE_ROUTE_MIN_USD)}), the app warns you. A larger amount or
        another chain may cost less.
      </p>

      <h2 id="cash-out">Cash out to another chain</h2>
      <p>
        From {XCHAIN_FROM}, a cash out can land as USDC on Base, Ethereum, Arbitrum or
        Solana, as USDT or USDC on BNB Chain{ARC_ENABLED ? ", as USDC on Arc" : ""}, or as USDC
        or USDG on X Layer. Pick the chain under <strong>Lands on</strong>, then the address
        there. It costs the usual {CASH_OUT_FEE_PERCENT} plus Relay&apos;s fee, and you see
        what arrives before you confirm.
      </p>
      {NEAR_OUT_ENABLED && (
        <p>
          On {NEAR_ON}, a cash out can also land as ZEC, BTC, SOL, NEAR, LTC or DOGE, as USDC
          on NEAR or as USDT on Tron, through NEAR Intents. Zcash payouts go to a transparent
          address, so they are public too.
        </p>
      )}
      <ul>
        <li>
          The app checks the price again right before your proof is made, and stops if it
          got worse.
        </li>
        <li>
          If {NEAR_OUT_ENABLED ? "the route" : "Relay"} can&apos;t deliver, the money goes back to your wallet on the chain you
          cashed out from. That refund is public.
        </li>
        <li>
          It goes at once, in one piece. Cashing out later or in pieces works on the same
          chain only, and Tempo isn&apos;t a starting point yet.
        </li>
      </ul>

      <h2 id="privacy">What is public</h2>
      <p>
        Both directions. The chain you pay from shows your wallet and the amount, and the
        vault shows the deposit. A cash out shows the amount and where it goes, on both
        chains. What you do with the money in between is covered in{" "}
        <Link href="/docs/privacy-model">what stays private</Link>.
      </p>
    </DocsLayout>
  );
}
