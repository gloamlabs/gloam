import type { Metadata } from "next";
import { ELYSIUM_ENABLED } from "@/lib/elysium";
import { BNB_ENABLED } from "@/lib/bnb";
import Link from "next/link";
import { AppLink } from "@/components/AppLink";
import { DocsLayout } from "@/components/DocsLayout";
import { FlowDiagram } from "@/components/docs/FlowDiagram";
import { SWAPS_PAUSED_SENTENCE, pqSwapsLiveAnywhere, swapMainnets, swapNewestLive, swapsPausedForMove } from "@/lib/vaultSwap";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";

/** New swaps go through the post-quantum routers (lib/vaultSwap, NEXT_PUBLIC_PQ_SWAPS). */
const PQ = pqSwapsLiveAnywhere();
/** The chains that take new swaps only through the newest routers. */
const BASE = swapNewestLive(8453);
const ETHEREUM = swapNewestLive(1);
const ELYSIUM = ELYSIUM_ENABLED && swapNewestLive(99901);
const BNB = BNB_ENABLED && swapNewestLive(56);
const and = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
/** The chains with two dollar stablecoins and the checked quotes. */
const DOLLAR_CHAINS = and([...(BASE ? ["Base"] : []), ...(ETHEREUM ? ["Ethereum"] : []), ...(BNB ? ["BNB Chain"] : [])]);
/** The chains with the shorter deadline (lib/vaultSwap swapDeadlineSeconds). */
const SHORT_DEADLINE = and([...(BASE ? ["Base"] : []), ...(ETHEREUM ? ["Ethereum"] : [])]);
const WHERE = swapMainnets();
/** Every mainnet vault moved to post-quantum proofs and the swap routers still run through the old vaults. */
const PAUSED = swapsPausedForMove();

export const metadata: Metadata = {
  title: "Private swaps",
  description: PAUSED
    ? `${SWAPS_PAUSED_SENTENCE} Who swapped stays private; the tokens and the amounts are public, like any DEX trade.`
    : `Swap straight from your private balance on ${WHERE} mainnet. Who swapped stays private; the tokens and the amounts are public, like any DEX trade.`,
};

export default function DocsPrivateSwapsPage() {
  return (
    <DocsLayout
      title="Private swaps"
      lede={
        PAUSED
          ? `${SWAPS_PAUSED_SENTENCE} Here is how a swap works, for when they are back.`
          : "Swap one token for another straight from your private balance. Who swapped stays private. The tokens and the amounts are public, like any trade on a DEX."
      }
      glance={[
        { label: "Who swapped", value: "Private" },
        { label: "Tokens and amounts", value: "Public" },
        { label: "Fee", value: `${CASH_OUT_FEE_PERCENT}, plus a price buffer` },
        { label: "Sent by", value: "The Gloam relay" },
      ]}
    >
      <h2 id="how">How a swap works</h2>
      <FlowDiagram
        title="One swap, one transaction"
        steps={[
          {
            n: "1",
            title: "Out of the vault",
            body: "The vault releases one of your private notes to a one-time escrow address, made for this swap alone.",
          },
          {
            n: "2",
            title: "Swap on a DEX",
            body: "The swap router buys an exact amount of the other token: on Tempo's stablecoin exchange on Tempo, on Uniswap v4 everywhere else.",
          },
          {
            n: "3",
            title: "Back in the vault",
            body: "The output goes straight back into the vault as a new private note that only you know.",
          },
        ]}
      />
      <p>
        If any step fails, the whole swap reverts and nothing moves. The Gloam relay always
        sends it and pays the gas, because sending it from your own wallet would put your
        wallet right next to the swap.
      </p>
      {PQ && (
        <p>
          A swap&apos;s proof is about 150 KB, more than one transaction can carry. The relay
          first writes parts of it on chain through GloamProofStage, in a few transactions
          that move no money, then sends the one that runs all three steps. A wrong or
          missing part only makes a call the vault refuses.
        </p>
      )}

      <h2 id="pairs">What you can swap</h2>
      <p>Mainnet only. On each network, any token for any other:</p>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Network</th>
              <th>Tokens</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Robinhood Chain</td>
              <td>
                USDG, $GLOAM, ETH, WETH, USDe, U, cbBTC, VIRTUAL and 20 Robinhood stock tokens
                (SPY, NVDA, TSLA, AAPL and more). AI, ORBIO, PONS and CASHCAT can be swapped out
                of, not into.
              </td>
            </tr>
            <tr>
              <td>Tempo</td>
              <td>USDC.e, pathUSD, USDT0, OUSD</td>
            </tr>
            {BASE && (
              <tr>
                <td>Base</td>
                <td>USDC, USDT, EURC, ETH</td>
              </tr>
            )}
            {ETHEREUM && (
              <tr>
                <td>Ethereum</td>
                <td>USDC, USDT, USDG, EURC, ETH. Not PYUSD: its pools are too thin.</td>
              </tr>
            )}
            {ELYSIUM && (
              <tr>
                <td>Elysium</td>
                <td>HYPE, USDC, KNTQ</td>
              </tr>
            )}
            {BNB && (
              <tr>
                <td>BNB Chain</td>
                <td>USDT, USDC, BNB</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <h2 id="private-public">What is private and what is public</h2>
      <ul>
        <li>
          <strong>Private:</strong> who swapped, which private balance it came from, and
          where the new balance goes next.
        </li>
        <li>
          <strong>Public:</strong> the two tokens, the two amounts, the time, and that it
          went through the Gloam swap router.
        </li>
      </ul>
      <p>A private swap hides you, not the trade.</p>

      <h3 id="tips">Keep a swap from linking back to you</h3>
      <ul>
        <li>
          Don&apos;t swap exactly what you deposited. Matching sizes are easy to line up.
        </li>
        <li>
          Don&apos;t cash out exactly what you received. Send it on, or cash out a different
          amount.
        </li>
        <li>The vaults are young, so there are few notes to hide among for now.</li>
      </ul>

      <h2 id="one-note">One note per swap</h2>
      <p>
        Your private balance can be made of several notes: each deposit, claimed payment or
        change is its own. A swap spends exactly one, so <strong>Max</strong> is your largest
        single note. Swap less than a note and the app first sets that part aside, privately
        and through the relay.
      </p>

      <h2 id="costs">What it costs</h2>
      <ul>
        <li>
          <strong>Vault fee: {CASH_OUT_FEE_PERCENT}</strong> of the amount you swap, the same
          as a cash out.
        </li>
        <li>
          <strong>Price buffer.</strong> The swap asks for a little less than the quote, so a
          small price move doesn&apos;t make it fail. It is 0.1% on Tempo and 0.5% on
          Robinhood Chain, or 0.2% there between ETH and USDG.
          {DOLLAR_CHAINS && ` On ${DOLLAR_CHAINS} it is 0.1% between two dollar stablecoins and 0.5% otherwise.`}
          {ELYSIUM && " On Elysium it is 0.5%."} What the trade doesn&apos;t use goes to the
          Gloam treasury, not back to you.
        </li>
        <li>
          <strong>Pool fees</strong> are already in the quoted price. The relay pays the gas.
          {ETHEREUM &&
            " On Ethereum that sets a smallest swap, shown in the app, because the vault fee has to cover the gas."}
        </li>
      </ul>
      <p>
        The amount shown is the least you get, and <strong>Details</strong> under the rate
        shows each part. The app prices the swap once more just before it goes. If the price
        moved against you by more than the buffer, nothing moves.
      </p>
      <p>
        What lands is a deposit, so the vault&apos;s{" "}
        <Link href="/docs/chain#limits">deposit limits</Link> apply to it. A swap also spends no
        more than a refund could bring back in one deposit.
      </p>

      {DOLLAR_CHAINS && (
        <>
          <h2 id="stablecoins">Price checks on {DOLLAR_CHAINS}</h2>
          <ul>
            <li>
              A swap that would move its pool by more than 2% is refused, and the app names a
              size that would go. From 1% it warns. EURC on Base{BNB ? " and BNB on BNB Chain are" : " is"}{" "}
              thin, so large swaps there are refused.
            </li>
            <li>
              Between two dollar stablecoins, a quote below 98 cents on the dollar is refused,
              and one below 99.5 cents is flagged.
            </li>
            <li>The route is the one that pays the most, sometimes through a third token.</li>
          </ul>
        </>
      )}

      <h2 id="refund">If a swap can&apos;t finish</h2>
      <p>
        <strong>It never landed.</strong> Nothing moved, and your money is still in the vault.
        About a minute later the app moves it to a fresh private balance through the relay,
        and you can get a new quote. Until that move lands, the old swap could still go
        through exactly as you made it, and the app counts it if it does. Only one of the two
        can land.
      </p>
      <p>
        <strong>Only its first step landed.</strong> A sent swap&apos;s proofs are public, so
        someone could copy that step to make the swap fail. They can&apos;t send your money
        anywhere: the escrow opens only to put it back in the vault for you. The app finishes
        that refund by itself.{" "}
        {PQ
          ? `You get back the note less the vault's fee (${CASH_OUT_FEE_PERCENT}) and 0.1%. Swaps made through an earlier router return 99% of the note.`
          : `You get back 99% of the note. The other 1% covers the vault's fee (${CASH_OUT_FEE_PERCENT}), and what is left goes to the Gloam treasury.`}
      </p>
      {PQ && (
        <>
          <p>
            <strong>Deadline.</strong> A swap can&apos;t land more than 30 minutes after it is
            made{SHORT_DEADLINE && `, or 10 on ${SHORT_DEADLINE}`}. Refunds and exits have no
            deadline.
          </p>
          <h3 id="exit">If the vault can&apos;t take the refund</h3>
          <p>
            A refund is a deposit, so it needs room under the vault&apos;s limit. If there is
            none, the money waits at the escrow. It stays yours and comes back privately once
            there is room.
          </p>
          <p>
            You can also take it out to any wallet with a one-time key only you have, and the
            relay can send that for you. <strong>An exit is public:</strong> anyone can see
            the wallet and the amount next to the swap, so use a wallet you have never used.
            Swaps made through an earlier router have no exit.
          </p>
        </>
      )}

      <h2 id="trust">What the router can and can&apos;t do</h2>
      <ul>
        <li>
          <strong>It can&apos;t take your money.</strong> Nobody can change its code. What
          passes through it can only go to your new note, your refund note, the treasury
          {PQ ? ", or a wallet you signed for with the exit key" : ""}.
        </li>
        <li>
          <strong>Exact output or nothing.</strong> It checks that it got the full amount of
          your new note. A pool that turns against a swap can keep at most the price buffer.
        </li>
        <li>
          <strong>Listed pools only.</strong> Off Tempo, its owner can add a Uniswap v4 pool
          only with 3 days of public notice, and can remove one at once. A swap names its
          route in advance, so a pool added later can&apos;t slip in. The Tempo router uses
          Tempo&apos;s exchange{PQ ? " and has no owner" : ""}.
        </li>
        <li>
          <strong>Issuers keep their powers.</strong> Robinhood can pause a stock token or
          block an address, as Paxos can with USDG{SHORT_DEADLINE ? ", and Circle and Tether with theirs" : ""}. A
          swap in a paused token fails and nothing moves. A refund in one waits.
        </li>
        <li>
          <strong>No outside review yet.</strong> <Link href="/security">Kann Audits</Link>{" "}
          reviewed the original vault contracts, not the routers{PQ ? " or GloamProofStage" : ""}.
          Those have had internal review only.
        </li>
      </ul>
      <p>
        Every router and vault address is at <Link href="/verify#contracts">/verify</Link>. The
        risks are in <Link href="/docs/threat-model#swaps">Security and trust</Link>.
      </p>

      <h2 id="build">Swaps in your app or agent</h2>
      <ul>
        <li>
          <strong>A link.</strong> Open the Swap tab with a swap filled in. The person checks
          the quote and taps Swap privately. See{" "}
          <Link href="/docs/partners#swap-link">trade privately with one link</Link>.
        </li>
        <li>
          <strong>SDK</strong> (<code>@gloamtrade/sdk</code>
          {PQ ? " 0.15.0 or later" : ""}): <code>quoteSwap</code>,{" "}
          <code>buildSwapIntent</code> and <code>sendSwap</code>, then{" "}
          <code>readSwapOutcome</code>, <code>buildSwapRefund</code> and{" "}
          <code>buildSwapExit</code> so the money always comes back. See the{" "}
          <a href="https://github.com/gloamlabs/gloam/tree/main/packages/sdk#private-swaps">SDK README</a>.
        </li>
        <li>
          <strong>MCP server</strong> (<code>@gloamtrade/mcp</code>
          {PQ ? " 0.16.0 or later" : ""}): <code>gloam_swap_quote</code>,{" "}
          <code>gloam_execute_private_swap</code> and <code>gloam_finish_swap</code>, under the
          agent&apos;s spending limits. The hosted server only quotes.
        </li>
        <li>
          <strong>Partner API:</strong> a quote and a relayed swap. See{" "}
          <Link href="/docs/partners#swaps">the partner API</Link>.
        </li>
      </ul>
      <p>
        The SDK and the MCP server refuse a swap with more than 2% price impact, or a dollar
        pair more than 2% apart, on every network. The Swap tab also compares a swap with
        market prices. The SDK does that only when you pass prices, and the MCP server
        doesn&apos;t.
      </p>

      <h2 id="sealed-trade">The old sealed trade</h2>
      <p>
        An earlier design tried to keep the size of a trade private too. No tokens moved, so
        the pool could end up owing an asset it did not hold. It is retired, and the mainnet
        vaults have no code for it. To swap today, open{" "}
        <AppLink href="/app/vault?tab=swap">Vault &gt; Swap</AppLink>.
      </p>
    </DocsLayout>
  );
}
