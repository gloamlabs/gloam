import type { Metadata } from "next";
import Link from "next/link";
import { DocsLayout } from "@/components/DocsLayout";
import { swapsPausedForMove } from "@/lib/vaultSwap";
import { joinNames, liveMainnetNames } from "@/lib/mainnet";
import { ELYSIUM_ENABLED } from "@/lib/elysium";
import { BNB_ENABLED } from "@/lib/bnb";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { STARKNET_ENABLED } from "@/lib/starknetPrivacy/config";
import { STELLAR_PRIVACY_NOTE } from "@gloamtrade/sdk";
import { STELLAR_LIVE, STELLAR_MCP_FROM } from "@/lib/stellarLive";
import { PQ_MAINNET } from "@/lib/proofSystemCopy";
import { STARKNET_DOCS_NAME, STARKNET_DOCS_NOTE } from "../starknet/starknetDocs";

export const metadata: Metadata = {
  title: "Agents",
  description:
    `Give an AI agent private payments on ${liveMainnetNames()}: connect the hosted server by URL, or run the MCP server that signs and pays under limits you set.`,
};

const README = "https://github.com/gloamlabs/gloam/blob/main/mcp/README.md";

export default function DocsAgentsPage() {
  return (
    <DocsLayout
      title="AI agents"
      lede="Give an AI agent a private balance it can pay and get paid from, under limits you set. For people who run an agent, and developers who build one."
      quickLinks={[
        { href: "#connect-by-url", label: "Try it in a chat" },
        { href: "#the-mcp-server", label: "Run the MCP server" },
        { href: "#spending-limits", label: "Spending limits" },
        { href: "/docs/integrate", label: "Agent kits and x402" },
      ]}
    >
      <p>
        An agent paying on a public chain shows every payment: who, how much and when. With Gloam the amounts and
        payees are hidden. Money going into and out of the vault stays public. Private swaps hide who swapped, not
        the tokens or the amounts{swapsPausedForMove() ? ", and they are paused while balances move to the post-quantum vaults" : ""}.
      </p>
      <p>There are three ways in:</p>
      <ul>
        <li>
          <strong>The hosted server,</strong> added by URL. It reads and plans. It can&apos;t sign or pay.
        </li>
        <li>
          <strong>
            The MCP server on your machine, <code>@gloamtrade/mcp</code>.
          </strong>{" "}
          It signs and pays, under your limits.
        </li>
        <li>
          <strong>
            The SDK, <code>@gloamtrade/sdk</code>.
          </strong>{" "}
          For an agent with its own code and wallet. Start with the <Link href="/docs/quickstart">quickstart</Link> or{" "}
          <code>examples/agent-shield</code>, the smallest complete agent.
        </li>
      </ul>
      <p id="kits">
        Building a kit or a marketplace for other people&apos;s agents? See{" "}
        <Link href="/docs/integrate">Agent kits and x402</Link>.{" "}
        <span id="virtuals">
          Agents built on GAME get Gloam as one worker: see{" "}
          <Link href="/docs/integrate#virtuals">Gloam for Virtuals agents</Link>.
        </span>
      </p>

      <h2 id="connect-by-url">Connect by URL</h2>
      <pre>
        <code>https://www.gloam.trade/mcp</code>
      </pre>
      <ul>
        <li>
          <strong>Claude</strong> (claude.ai and Claude Desktop): Settings, Connectors, Add custom connector, then
          paste the URL.
        </li>
        <li>
          <strong>ChatGPT</strong>: Settings, Apps and connectors. Turn on developer mode, then create a connector with
          the URL and no authentication.
        </li>
        <li>
          <strong>Claude Code</strong>:{" "}
          <code>claude mcp add --transport http gloam-hosted https://www.gloam.trade/mcp</code>
        </li>
        <li>
          <strong>Cursor, VS Code and others</strong>:{" "}
          <code>{`{ "mcpServers": { "gloam-hosted": { "url": "https://www.gloam.trade/mcp" } } }`}</code>
        </li>
      </ul>
      <p>
        Ask it for a network&apos;s vault and assets, a swap quote, public vault totals, a payment request link, the
        steps for a deposit, or MPP code. It also checks proofs, with the same checks as{" "}
        <Link href="/verify">/verify</Link>.
      </p>
      <p>
        It never needs a private key, a recovery phrase or a note secret. A call that looks like it carries one is
        refused with a warning, and nothing is kept.
      </p>

      <h2 id="the-mcp-server">The MCP server</h2>
      <pre>
        <code>npx -y @gloamtrade/mcp</code>
      </pre>
      <p>
        It runs on your machine and keeps keys and note secrets away from the model. The agent sees short handles for
        its balances, never the secrets. <a href={`${README}#setup`}>Setup and every setting</a> are in the README.
      </p>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>To</th>
              <th>Tools</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Look around, without signing</td>
              <td>
                <code>gloam_info</code>, <code>gloam_privacy_status</code>, <code>gloam_list_notes</code>,{" "}
                <code>gloam_receive_tag</code>, <code>gloam_get_limits</code>, <code>gloam_get_spending_report</code>
              </td>
            </tr>
            <tr>
              <td>Deposit</td>
              <td>
                <code>gloam_plan_shield</code>, then <code>gloam_execute_shield</code>
              </td>
            </tr>
            <tr>
              <td>Pay someone, or a 402</td>
              <td>
                <code>gloam_pay_x402</code> plans, <code>gloam_execute_private_pay</code> pays,{" "}
                <code>gloam_fetch_paid</code> fetches a URL and pays for it in one go
              </td>
            </tr>
            <tr>
              <td>Get paid</td>
              <td>
                <code>gloam_payment_requirements</code>, <code>gloam_verify_payment</code>
              </td>
            </tr>
            <tr>
              <td>Swap</td>
              <td>
                <code>gloam_swap_quote</code>, <code>gloam_execute_private_swap</code>,{" "}
                <code>gloam_finish_swap</code>
              </td>
            </tr>
            {PQ_MAINNET && (
              <tr>
                <td>Move an old balance to the new vault</td>
                <td>
                  <code>gloam_move_to_new_vault</code>
                </td>
              </tr>
            )}
            <tr>
              <td>Send test ETH in public, on Robinhood Chain testnet</td>
              <td>
                <code>gloam_execute_transfer</code>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>If a private path is not live, a tool says so and returns a plan. It never reports a payment that did not happen.</p>
      {STARKNET_ENABLED && (
        <>
          <h3 id="starknet">On {STARKNET_DOCS_NAME}</h3>
          <p>
            From 0.12.0 the server has <code>gloam_starknet_*</code> tools: info,
            balance, register, add, pay, cash out and transaction status. The
            agent&apos;s key (<code>GLOAM_AGENT_PRIVATE_KEY</code>) opens the same
            private Starknet account the app opens for that wallet. Spending
            limits name the network <code>starknet-mainnet</code>, and a payment
            or cash out counts its amount and Gloam&apos;s fee. {STARKNET_DOCS_NOTE}{" "}
            See <Link href="/docs/starknet#mcp">{STARKNET_DOCS_NAME}</Link>.
          </p>
        </>
      )}
      {STELLAR_LIVE && (
        <>
          <h3 id="stellar">On Stellar</h3>
          <p>
            From {STELLAR_MCP_FROM} the server has <code>gloam_stellar_*</code> tools: info, balance, accept, pay, pay a
            team and cash out. The agent&apos;s key (<code>GLOAM_AGENT_PRIVATE_KEY</code>) opens the same private Stellar
            account the app opens for that wallet, and the agent never needs XLM. Spending limits name the network{" "}
            <code>stellar-mainnet</code>, and a team is checked person by person. {STELLAR_PRIVACY_NOTE} See{" "}
            <Link href="/docs/stellar#agents">Stellar</Link>.
          </p>
        </>
      )}

      <h2 id="spending-limits">Spending limits</h2>
      <p>
        <strong>No limits means no spending.</strong> A server with a key but no limits refuses every spend until you
        set them, or turn them off on purpose. You can limit:
      </p>
      <ul>
        <li>
          <strong>Assets:</strong> which tokens it may move, matched by contract address.
        </li>
        <li>
          <strong>Per payment</strong> and <strong>per day</strong> (any 24 hours).
        </li>
        <li>
          <strong>Recipients:</strong> anyone, or only the payees you list.
        </li>
        <li>
          <strong>Expiry:</strong> a date after which it can&apos;t spend.
        </li>
        <li>
          <strong>Tools:</strong> which of pay, send, shield, swap and move it may use. Swap is off unless you list it.
        </li>
        <li>
          <strong>Attempts and network fees</strong> per day.
        </li>
      </ul>
      <p>
        Every spend is checked and logged before anything is proved or signed, so two calls at once can&apos;t both
        squeeze under the daily cap. A refusal gives a plain reason, such as &ldquo;that would bring today to 14
        PathUSD, over the limit of 12 a day&rdquo;. The <a href={`${README}#spending-limits`}>README</a> has the file
        format.
      </p>
      <p>
        <strong>Where they hold.</strong> Your server enforces them, off chain. The vault does not. They stop a confused
        or manipulated agent. They do not stop someone who has the raw key or the note store, or an agent tricked into
        paying a payee you allowed. Start with small limits, and on mainnet sign with a wallet that has its own policy,
        such as a Turnkey server wallet.
      </p>
      <p>
        The SDK and the MCP server were not part of the{" "}
        <Link href="/docs/threat-model#reviews">Kann Audits review</Link>, which covered the original vault contracts.
      </p>

      <h2 id="fund-link">Fund an agent with one link</h2>
      <p>
        This link opens Gloam with the agent&apos;s address, amount, token and network filled in. Nothing is sent until
        the user confirms.
      </p>
      <pre>
        <code>{`https://gloam.trade/app/vault?tab=move&mode=pay#to=<address>&amount=<amount>&asset=<token>&chain=<network>&name=<name>&note=<note>`}</code>
      </pre>
      <ul>
        <li>
          <code>to</code>: a 0x address, an ENS name, or a Gloam address (<code>gloamr2.…</code> or{" "}
          <code>gloamr1.…</code>). A 0x address with mixed case must have a valid checksum.
        </li>
        <li>
          <code>amount</code>: optional, in whole tokens, such as <code>12.5</code>. Filled in only when{" "}
          <code>asset</code> names a token Gloam knows on that network.
        </li>
        <li>
          <code>asset</code>: the token&apos;s symbol or address on that network.
        </li>
        <li>
          <code>chain</code>: <code>robinhood-mainnet</code>, <code>tempo-mainnet</code>, <code>base-mainnet</code> or{" "}
          <code>ethereum-mainnet</code>. Without <code>-mainnet</code>, the testnet.
        </li>
        <li>
          <code>name</code> (up to 40 characters) and <code>note</code> (up to 80): optional. The note is sealed inside
          a payment to a Gloam address. For a 0x address or ENS name, only the payer sees it.
        </li>
      </ul>
      <p>
        Keep the fields after the <code>#</code>: browsers never send that part to a server. A field that does not check
        out is left blank, with the reason shown.
      </p>
      <p>
        <strong>A Gloam address gets a private payment,</strong> free, with the amount hidden.{" "}
        <strong>A 0x address or ENS name gets a cash out</strong> for {CASH_OUT_FEE_PERCENT}: the payer&apos;s wallet
        does not show, but the receiving wallet, the token and the amount are public.
      </p>

      <h2 id="top-ups">Keep an agent topped up</h2>
      <p>
        Refill an agent&apos;s wallet from your private balance on a schedule, with Gloam closed. Open{" "}
        <Link href="/app/vault?tab=topups">Agent top-ups</Link> and pick the wallet, a stablecoin, an amount, how often
        and how many.
      </p>
      <p>
        You pay for the whole series up front. Your browser proves one cash out per top-up and hands each proof to
        Gloam&apos;s relay, which sends it at a random time on its day. A proof fixes the amount and the wallet, so the
        relay can only send it as it is or not at all.
      </p>
      <ul>
        <li>
          <strong>Up to about 90 days ahead:</strong> 12 weekly top-ups, or 7 every 2 weeks. Setup takes about a minute
          each, with the tab open.
        </li>
        <li>
          <strong>Cancel any that has not gone.</strong> The money first moves to a fresh private balance, which ends the
          old proof.
        </li>
        <li>
          <strong>Not from a fresh deposit.</strong> A series starts 6 hours after the deposit behind it, once 3 more
          deposits or payments from others have reached the vault.
        </li>
        <li>
          <strong>Each one pays the usual {CASH_OUT_FEE_PERCENT} fee,</strong> at the vault&apos;s rate that day. If the
          rate goes up, the agent gets a little less.
        </li>
        <li>
          <strong>An alert if one fails.</strong> Give an https address and the relay posts <code>status</code>,{" "}
          <code>series</code> and <code>at</code> to it. Whoever runs that address learns when it happened.
        </li>
        <li>
          <strong>
            On {joinNames(["Robinhood Chain", "Tempo", "Base", ...(ELYSIUM_ENABLED ? ["Elysium"] : []), ...(BNB_ENABLED ? ["BNB Chain"] : [])])}.
          </strong>{" "}
          Not on Ethereum, where gas costs more than the fee brings in.
        </li>
      </ul>
      <p>
        <strong>What shows.</strong> Each top-up is a public cash out: the amount, the agent&apos;s wallet and the time.
        They land in one wallet, so anyone can add them up. Only where the money came from stays private.
      </p>
      <p>
        <strong>What you still need.</strong> Top-ups send stablecoins only, so the agent needs its own gas everywhere
        but Tempo. And keep your backup current: the balances behind the proofs, and the only way to cancel, are in your
        browser.
      </p>

      <h2 id="x402">Private payments over HTTP 402</h2>
      <p>
        Agents pay for tools and data over HTTP 402. The usual settlement is public: amount, payer and payee. Gloam&apos;s{" "}
        <code>gloam-private</code> scheme pays the seller from the agent&apos;s private balance instead:
      </p>
      <ol>
        <li>The agent sends a private payment to the seller. No operator or facilitator holds its key or money.</li>
        <li>
          It retries the request with the payment note, sealed to the seller&apos;s receive tag, and the transaction.
        </li>
        <li>The seller opens the note and moves it to a fresh one before serving, so the payer can&apos;t take it back.</li>
      </ol>
      <p>
        The public sees that private transfers happened, nothing more. This is not a Tempo Zone, whose operator sees
        every transaction inside it. To sell this way, see <Link href="/docs/integrate#marketplaces">x402 marketplaces</Link>.
        To keep payments private and still checkable later, see{" "}
        <Link href="/docs/integrate#commitments">payment receipts</Link>.
      </p>

      <h2 id="checks">Check a payment before it is made</h2>
      <p>
        The server can ask an outside service before each payment, and pays only on an allow. A refusal, an error or no
        answer within five seconds means nothing is spent. Both checks are off until you add their settings to{" "}
        <code>~/.gloam/agent.env</code> or the environment. With both on, both must allow.
      </p>

      <h3 id="check-before-paying">Agent Wormhole: is the request safe?</h3>
      <p>
        A 402 is text the payee wrote, and the agent reads it.{" "}
        <a href="https://agentwormhole.com" target="_blank" rel="noreferrer">
          Agent Wormhole
        </a>{" "}
        scans it for hidden instructions and tells whether it changed since it was first seen. It sees the payment
        request and nothing else.
      </p>
      <pre>
        <code>GLOAM_WORMHOLE_KEY=your-agent-wormhole-key</code>
      </pre>

      <h3 id="check-budget-before-paying">VEYA: is it within budget?</h3>
      <p>
        <a href="https://veyanet.tech" target="_blank" rel="noreferrer">
          VEYA
        </a>{" "}
        keeps a budget per agent. The agent id is one you choose, and a wallet address is refused.
      </p>
      <pre>
        <code>{`GLOAM_VEYA_KEY=your-veya-key
GLOAM_VEYA_URL=https://api.veyanet.tech/guard/v1/check
GLOAM_VEYA_AGENT_ID=an-id-you-choose`}</code>
      </pre>
      <ul>
        <li>
          <strong>It covers USDG on Robinhood Chain.</strong> With the check on, the server pays in nothing else.
        </li>
        <li>
          <strong>VEYA sees</strong> the agent id, the chain, the asset, the amount and the payee. It never sees what was
          bought, a note, a balance, a wallet or a key. What it keeps is VEYA&apos;s to say.
        </li>
        <li>
          <strong>It checks payments only:</strong> <code>gloam_execute_private_pay</code> and{" "}
          <code>gloam_fetch_paid</code>. Swaps and the public test transfer go through your spending limits, not VEYA.
          Leave <code>swap</code> out of the limits if every private spend must pass VEYA.
        </li>
        <li>
          <strong>Your server enforces it, off chain,</strong> so it holds only while the notes and the key are nowhere
          else.
        </li>
      </ul>
      <p>
        Set <code>GLOAM_VEYA_ANCHOR_URL</code> to <code>https://api.veyanet.tech/guard/v1/anchor</code> as well, and each
        payment gets a receipt: one hash that VEYA writes on chain. It gets the hash and the agent id, not the amount or
        the payee. The receipt is made after the payment, so keep the server running until it is done.{" "}
        <code>gloam_retry_veya_receipts</code> shows where it stands and tries again without paying. A receipt proves a
        payment of at least the stated amount, not who got it or what was delivered. The{" "}
        <a href={`${README}#the-receipt-after-a-payment`}>README</a> has every status and rule, and{" "}
        <code>examples/veya-receipt</code> has the code.
      </p>
    </DocsLayout>
  );
}
