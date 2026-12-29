import type { Metadata } from "next";
import Link from "next/link";
import { AppLink } from "@/components/AppLink";
import { DocsLayout } from "@/components/DocsLayout";
import { FAUCET_URL } from "@/lib/faucet";
import { baseSepoliaPool, ethereumSepoliaPool } from "@/lib/mainnet";
import { CIRCLE_FAUCET_URL, PAXOS_FAUCET_URL } from "@/lib/tokens";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { SHOW_TESTNETS } from "@/lib/showTestnets";
import { BASE_SEPOLIA_PQ, FINAL_KEY_TESTNET_NAMES, PQ_MAINNET, PQ_TESTNET_NAMES, agree } from "@/lib/proofSystemCopy";

/** Base Sepolia shows in the app once its pool is filled in (lib/mainnet.ts). */
const BASE_SEPOLIA_LIVE = baseSepoliaPool() !== null;
const CDP_FAUCET_URL = "https://portal.cdp.coinbase.com/products/faucet";
/** Ethereum Sepolia shows in the app once its pool is filled in (lib/mainnet.ts). */
const ETHEREUM_SEPOLIA_LIVE = ethereumSepoliaPool() !== null;
const GOOGLE_SEPOLIA_FAUCET_URL = "https://cloud.google.com/application/web3/faucet/ethereum/sepolia";
const POW_SEPOLIA_FAUCET_URL = "https://sepolia-faucet.pk910.de/";

export const metadata: Metadata = {
  title: "Practice on testnet",
  description:
    "Practice with Gloam on testnet before you use mainnet: networks, faucets, the steps to try, and troubleshooting on Robinhood Chain testnet, Tempo Moderato, Base Sepolia and Ethereum Sepolia.",
  // While the testnets are out of view (lib/showTestnets) the guide stays at its
  // address, for older links and blog posts, but out of search and the sitemap.
  ...(SHOW_TESTNETS ? {} : { robots: { index: false } }),
};

export default function DocsTestnetPage() {
  return (
    <DocsLayout
      title="Practice on testnet"
      lede="Try a deposit, a private payment and a cash out with test money before you use the real thing. Testnet runs the same app and the same steps as mainnet."
      glance={[
        { label: "You need", value: "A browser wallet" },
        { label: "Networks", value: "Four testnets" },
        { label: "Private swaps", value: "Mainnet only" },
        { label: "Value", value: "Test funds only" },
      ]}
      quickLinks={[
        { href: "/app", label: "Open the app" },
        { href: "https://x.com/dukedotsol/status/2077117792520634789", label: "Watch the demo on X" },
      ]}
    >
      <h2 id="steps">The steps</h2>
      <ol>
        <li>
          Open <AppLink href="/app">the app</AppLink>, pick a testnet in the network selector and
          connect your wallet.
        </li>
        <li>
          Get test funds from <a href="#network">your network&apos;s faucet</a>, to the address you use
          in Gloam.
        </li>
        <li>
          <AppLink href="/app/vault?tab=shield">Add</AppLink> a small amount to your private balance.
        </li>
        <li>
          <AppLink href="/app/vault?tab=move">Pay</AppLink> yourself or a friend, or make a claim link.
          The proof is made in your browser, so keep the tab open.
        </li>
        <li>
          Cash out a little to your wallet and look at it on the explorer: the amount and the address
          are public.
        </li>
        <li>
          Export a backup in <AppLink href="/app/settings">Settings</AppLink>. Clearing site data
          removes notes you have not backed up.
        </li>
      </ol>
      <p>
        Test funds never move to mainnet. When you are ready, pick a network marked Mainnet and start
        small.
      </p>

      <h2 id="network">Networks and faucets</h2>

      <h3 id="robinhood">Robinhood Chain testnet</h3>
      <p>
        Assets: test ETH, USDG and sample stock tokens. A wallet set to &quot;Robinhood Chain&quot; is
        often on mainnet (4663), so check the chain ID.
      </p>
      <ul>
        <li>
          <strong>Chain ID</strong> <code>46630</code>, <strong>RPC</strong>{" "}
          <code>https://rpc.testnet.chain.robinhood.com</code>,{" "}
          <a href="https://explorer.testnet.chain.robinhood.com" target="_blank" rel="noreferrer">
            explorer
          </a>
        </li>
        <li>
          <strong id="faucet">Test ETH and stock tokens:</strong>{" "}
          <a href={FAUCET_URL} target="_blank" rel="noreferrer">
            Robinhood Chain&apos;s faucet
          </a>
          , once every 24 hours
        </li>
        <li>
          <strong>Test USDG:</strong>{" "}
          <a href={PAXOS_FAUCET_URL} target="_blank" rel="noreferrer">
            Paxos&apos;s faucet
          </a>
        </li>
      </ul>

      <h3 id="tempo">Tempo Moderato</h3>
      <p>
        Chain ID <code>42431</code>. Assets are test stablecoins with 6 decimals, such as PathUSD, and
        gas is paid in a stablecoin too. Use the faucet button in the app.
      </p>

      <h3 id="base">Base Sepolia</h3>
      <p>
        {BASE_SEPOLIA_LIVE
          ? "Chain ID 84532."
          : "Chain ID 84532. It is not in the app yet; this is how it will work."}{" "}
        It runs the mainnet vault with {BASE_SEPOLIA_PQ ? "post-quantum proofs" : "the final keys"}. Limits: 500 USDC or
        EURC per deposit and 25,000 in total, 0.2 ETH per deposit and 10 in total. The cash-out fee is
        0.25% (Base mainnet&apos;s is {CASH_OUT_FEE_PERCENT}). There is no USDT here.
        {BASE_SEPOLIA_PQ &&
          " Test money added before the move stays in the old Base Sepolia vault until you move it."}
      </p>
      <ul>
        <li>
          <strong>RPC</strong> <code>https://sepolia.base.org</code>,{" "}
          <a href="https://sepolia.basescan.org" target="_blank" rel="noreferrer">
            explorer
          </a>
        </li>
        <li>
          <strong>Test USDC and EURC:</strong>{" "}
          <a href={CIRCLE_FAUCET_URL} target="_blank" rel="noreferrer">
            Circle&apos;s faucet
          </a>
          , on Base Sepolia
        </li>
        <li>
          <strong>Test ETH:</strong> a Base Sepolia faucet such as{" "}
          <a href={CDP_FAUCET_URL} target="_blank" rel="noreferrer">
            Coinbase&apos;s
          </a>
          . A little is enough.
        </li>
      </ul>

      <h3 id="ethereum">Ethereum Sepolia</h3>
      <p>
        {ETHEREUM_SEPOLIA_LIVE
          ? "Chain ID 11155111."
          : "Chain ID 11155111. It is not in the app yet; this is how it will work."}{" "}
        It runs the mainnet vault {PQ_MAINNET ? "as it was before the move, with Groth16 proofs and the final keys" : "with the final keys"}.
        Limits: 500 of each stablecoin per deposit and 25,000 in total, 0.2 ETH per deposit and 10 in
        total. The cash-out fee is 0.25% (mainnet&apos;s is {CASH_OUT_FEE_PERCENT}). There is no USDT
        here.
      </p>
      <ul>
        <li>
          <strong>RPC</strong> <code>https://ethereum-sepolia-rpc.publicnode.com</code>,{" "}
          <a href="https://sepolia.etherscan.io" target="_blank" rel="noreferrer">
            explorer
          </a>
        </li>
        <li>
          <strong>Sepolia ETH:</strong>{" "}
          <a href={GOOGLE_SEPOLIA_FAUCET_URL} target="_blank" rel="noreferrer">
            Google Cloud&apos;s faucet
          </a>{" "}
          (Google account) or the{" "}
          <a href={POW_SEPOLIA_FAUCET_URL} target="_blank" rel="noreferrer">
            Sepolia PoW faucet
          </a>{" "}
          (your browser mines for a few minutes, no account)
        </li>
        <li>
          <strong>Test USDC and EURC:</strong>{" "}
          <a href={CIRCLE_FAUCET_URL} target="_blank" rel="noreferrer">
            Circle&apos;s faucet
          </a>
          , on Ethereum Sepolia
        </li>
        <li>
          <strong>Test PYUSD and USDG:</strong>{" "}
          <a href={PAXOS_FAUCET_URL} target="_blank" rel="noreferrer">
            Paxos&apos;s faucet
          </a>
          , on Ethereum Sepolia
        </li>
      </ul>

      <h2 id="keys">How it differs from mainnet</h2>
      <p>
        The Robinhood Chain and Tempo testnets use development keys, which are for practice only.
        {PQ_TESTNET_NAMES ? ` ${PQ_TESTNET_NAMES} ${agree(PQ_TESTNET_NAMES, "checks", "check")} post-quantum proofs, like mainnet.` : ""}
        {FINAL_KEY_TESTNET_NAMES ? ` ${FINAL_KEY_TESTNET_NAMES} ${agree(FINAL_KEY_TESTNET_NAMES, "uses", "use")} the final keys from the ceremony.` : ""}{" "}
        See <Link href="/docs/threat-model#proof-systems">proof systems and keys</Link>. There are no
        private swaps on testnet; <Link href="/docs/private-swaps">they run on mainnet</Link>.
      </p>

      <h2 id="troubleshooting">Troubleshooting</h2>
      <ul>
        <li>
          <strong>Wrong network.</strong> Pick the testnet in the network selector, then switch your
          wallet to the chain ID above.
        </li>
        <li>
          <strong>Proof stuck or failed.</strong> Reload, keep one tab open, and try a smaller amount
          or a faster computer.
        </li>
        <li>
          <strong>Root or tree mismatch.</strong> Someone else used the vault at the same moment. Wait
          a few seconds and try again.
        </li>
        <li>
          <strong>No balance after adding.</strong> Check the transaction succeeded on the explorer,
          then reload.
        </li>
        <li>
          <strong>RPC limits.</strong> The public RPCs are shared. Wait and try again.
        </li>
      </ul>
      <p>
        Still stuck? Mail <a href="mailto:hello@gloam.trade">hello@gloam.trade</a> with the transaction
        hash, never a seed phrase.
      </p>
    </DocsLayout>
  );
}
