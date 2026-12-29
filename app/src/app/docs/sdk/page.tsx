import type { Metadata } from "next";
import Link from "next/link";
import { DocsLayout } from "@/components/DocsLayout";
import { SITE_MAINNET_NAMES } from "@/lib/siteMainnets";
import { pqSwapsLiveAnywhere, swapMainnets, swapsPausedForMove } from "@/lib/vaultSwap";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { STARKNET_ENABLED } from "@/lib/starknetPrivacy/config";
import { STELLAR_PRIVACY_NOTE, STELLAR_TEAM_MAX } from "@gloamtrade/sdk";
import { STELLAR_LIVE, STELLAR_SDK_FROM } from "@/lib/stellarLive";
import { STARKNET_DOCS_NAME, STARKNET_DOCS_NOTE } from "../starknet/starknetDocs";

export const metadata: Metadata = {
  title: "SDK",
  description:
    `@gloamtrade/sdk: private payments for apps and agents on ${SITE_MAINNET_NAMES}.`,
};

export default function DocsSdkPage() {
  return (
    <DocsLayout
      title="SDK"
      lede={`@gloamtrade/sdk puts private balances and payments in your app or agent, on ${SITE_MAINNET_NAMES}. This page is how it works. To write code now, start with the quickstart.`}
      quickLinks={[
        { href: "/docs/quickstart", label: "Quickstart" },
        { href: "/docs/sdk/reference", label: "API reference" },
        { href: "#receive", label: "Take payments" },
        { href: "/docs/partners", label: "Partner API" },
      ]}
    >
      <h2>What you can build</h2>
      <ul>
        <li>
          <strong>Private balances.</strong> Deposit, hold, and cash out to any address.
        </li>
        <li>
          <strong>Private payments.</strong> Send inside the vault to a Gloam address. See{" "}
          <Link href="/docs/private-pay">private payments</Link>.
        </li>
        <li>
          <strong>Payment requests.</strong> Ask to be paid, and <a href="#receive">credit each payment by its note</a>.
        </li>
        <li>
          <strong>Proofs.</strong> Let a holder prove a balance or a payment to one person. See{" "}
          <Link href="/docs/proofs">proofs</Link>.
        </li>
        <li>
          <strong>Private swaps.</strong>{" "}
          {swapsPausedForMove()
            ? "Paused while balances move to the post-quantum vaults."
            : `On ${swapMainnets()}, from SDK ${pqSwapsLiveAnywhere() ? "0.15.0" : "0.5.0"}.`}{" "}
          A swap hides who swapped, not the tokens or the amounts. See{" "}
          <Link href="/docs/private-swaps">private swaps</Link>.
        </li>
      </ul>

      <h2>Install</h2>
      <pre>
        <code>{`npm install @gloamtrade/sdk viem
npm install snarkjs   # optional, for Groth16 proofs`}</code>
      </pre>
      <p>
        It ships TypeScript source, for the browser or node. In Next, add it to <code>transpilePackages</code>. You need{" "}
        <code>snarkjs</code> only for the testnets that still use Groth16, notes in the old vaults, and shareable proofs.
      </p>

      <h2 id="model">How it works</h2>
      <p>
        A private balance is a <strong>note</strong>. Its secret is the only thing that can spend it, and it never leaves
        your code.
      </p>
      <pre>
        <code>{`commitment = Poseidon(secret, amount, asset)   // goes into the vault's tree
nullifier  = Poseidon(secret, commitment)      // published when the note is spent`}</code>
      </pre>
      <p>
        A deposit adds the commitment to the vault&apos;s tree. To spend, you prove you know the secret of some commitment
        in the tree, without saying which, and publish the nullifier so it can&apos;t be spent twice.
      </p>
      <p>
        Every action is an <strong>intent</strong> with two parts. The <code>plan</code> says what will happen, with no
        secrets, so you can log it or show it to an agent. The <code>exec</code> is the call to send. The SDK never holds
        a key: your wallet signs deposits, and <code>relayIntent</code> can send payments and cash outs, so your wallet
        does not appear.
      </p>

      <h2 id="networks">Networks</h2>
      <pre>
        <code>{`const net = pqNetwork(mainnetNetwork("tempo")!);   // net.pool, net.deployBlock, net.assets`}</code>
      </pre>
      <ul>
        <li>
          <strong>Always wrap a mainnet in <code>pqNetwork</code></strong> and pass <code>net.pool</code>. On their own,{" "}
          <code>mainnetNetwork</code> and a builder with no <code>poolAddress</code> still give the old vault, and a
          builder with no <code>chainId</code> uses Robinhood Chain testnet. That keeps older code working. Use SDK 0.13.1
          or later.
        </li>
        <li>
          <strong>The vault decides the proof.</strong> Every EVM mainnet and Base Sepolia use <code>pqProver</code>. The
          old vaults (<code>net.legacyPool</code>) and the other testnets use <code>artifactProver</code>.
        </li>
        <li>
          <strong>Read limits and fees live.</strong> <code>readDepositLimit</code> gives the vault&apos;s limit now; the{" "}
          <code>depositLimit</code> on an asset is an older snapshot. A cash out costs {CASH_OUT_FEE_PERCENT}, taken when
          it lands, and <code>readCashOutFeeBps</code> reads the rate.
        </li>
        <li>
          <strong>Some assets take no new deposits.</strong> They carry <code>delisted: true</code>. A note already held
          in one still sends, cashes out and swaps out.
        </li>
      </ul>
      <p>
        Addresses, assets and what differs on each chain are on <Link href="/docs/chain">Networks</Link>.
      </p>

      {STARKNET_ENABLED && (
        <>
          <h3 id="starknet">{STARKNET_DOCS_NAME}</h3>
          <p>
            From 0.10.0, <code>@gloamtrade/sdk/starknet</code> opens the same
            private Starknet account the app opens, and adds, pays (one person
            or up to 28 in one proof), cashes out and makes claim links through
            Gloam&apos;s routes. It runs on Starknet&apos;s own privacy pool, not
            the vault, and needs <code>starknet</code> and StarkWare&apos;s
            privacy SDK next to it. {STARKNET_DOCS_NOTE} Errors are typed:{" "}
            <code>StarknetOffError</code>, <code>StarknetBusyError</code>,{" "}
            <code>StarknetFeeChangedError</code> and{" "}
            <code>StarknetInsufficientError</code>. See{" "}
            <Link href="/docs/starknet#sdk">{STARKNET_DOCS_NAME}</Link>.
          </p>
        </>
      )}

      {STELLAR_LIVE && (
        <>
          <h3 id="stellar">Stellar</h3>
          <p>
            From {STELLAR_SDK_FROM}, <code>@gloamtrade/sdk/stellar</code> opens the same private Stellar account the app
            opens, and reads its balance, accepts payments, pays one person or a team of up to {STELLAR_TEAM_MAX} in one
            transaction, and cashes out, through Gloam&apos;s relay. It needs <code>@stellar/stellar-sdk</code> next to
            it. {STELLAR_PRIVACY_NOTE} Errors are <code>StellarError</code>, with a <code>code</code> and{" "}
            <code>maybeSent</code>. See <Link href="/docs/stellar#agents">Stellar</Link>.
          </p>
        </>
      )}

      <h2 id="receive">Take payments and read their notes</h2>
      <p>
        Ask to be paid privately with a note on each payment, such as an invoice number, and credit each payment by its
        note. Only your key reads the note.
      </p>
      <ol>
        <li>
          <strong>Make a receive key.</strong> Share its Gloam address. Keep the whole key on your server.
        </li>
        <li>
          <strong>Make a request link.</strong> It carries your address, the network, the token, an optional amount and a
          note of up to 80 characters.
        </li>
        <li>
          <strong>Find payments.</strong> <code>scanIncomingPayments</code> returns each one sealed to your key that is in
          the vault and not spent. Resume from <code>scannedTo + 1</code>.
        </li>
        <li>
          <strong>Secure it, then credit.</strong> Until you move a payment, the payer could still spend it back.{" "}
          <code>sweepReceivedNote</code> moves it to a note only you know, through the relay, so your server needs no gas.
          Credit it only when the sweep returns <code>final: true</code>.
        </li>
      </ol>
      <pre>
        <code>{`import {
  mainnetNetwork, pqNetwork, generateReceiveKey, buildPaymentRequestLink,
  scanIncomingPayments, notePackageToExport,
  sweepReceivedNote, sweepChainFromClient, relaySubmitter, findRequestAsset,
} from "@gloamtrade/sdk";

const net = pqNetwork(mainnetNetwork("robinhood")!);
const key = await generateReceiveKey();       // keep the whole key secret, mlkemSeed included
const usdg = findRequestAsset(net, "USDG")!;  // the token you credit

const link = buildPaymentRequestLink({
  payTo: key.tag, network: net, asset: "USDG", amount: "25", note: "agent:42",
});

const { payments, scannedTo } = await scanIncomingPayments({ client, network: net, receiveKey: key });

for (const p of payments) {
  const r = await sweepReceivedNote({
    note: await notePackageToExport(p.notePackage),
    poolAddress: net.pool, chainId: net.chainId,
    prove: pqProve("transfer"),                // from the quickstart
    chain: sweepChainFromClient(client, { pool: net.pool, fromBlock: net.deployBlock }),
    submit: relaySubmitter(),
    beforeSubmit: (fresh) => saveNote(fresh),  // persist before it is sent
  });
  // Anyone can pay in any token the vault takes: credit only the one you priced in.
  if (r.final && p.asset.toLowerCase() === usdg.address.toLowerCase()) creditAgent(p.note, p.amountWei);
}`}</code>
      </pre>
      <p>
        A payer can also hand you the sealed code (<code>gloam2t.…</code>) their app shows after paying. Check it with{" "}
        <code>openIncomingPayment</code>. For a payment made into an old vault, scan with the network before{" "}
        <code>pqNetwork</code> and a Groth16 prover, as{" "}
        <code>packages/sdk/examples/receive-and-credit.ts</code> does.
      </p>

      <h2 id="addresses">Gloam addresses</h2>
      <h3 id="post-quantum">Post-quantum addresses</h3>
      <p>
        <code>generateReceiveKey()</code> makes a <code>gloamr2.…</code> address. Payments to it are sealed with both
        ML-KEM-768 and P-256. Store the whole key: <code>mlkemSeed</code> is as secret as <code>privateJwk</code>.
        Payers need SDK 0.12.0 or later.
      </p>
      <p>
        An older <code>gloamr1.…</code> key keeps working. <code>upgradeReceiveKey(key)</code> adds the new half and still
        opens payments to the old address.
      </p>

      <h3 id="short-addresses">Short addresses</h3>
      <p>
        A <code>gloamr2.…</code> address is about 1,700 characters. Its short form, <code>gloamr3.…</code>, is 36. It
        points to where the full address is written on Base.
      </p>
      <ul>
        <li>
          <strong>To make one:</strong> <code>shortReceiveTag(tag)</code> works it out, and{" "}
          <code>shortReceiveTagStageCall(tag)</code> is the call that writes it, about 331,000 gas on Base.
        </li>
        <li>
          <strong>To pay one:</strong> pass it wherever the SDK takes a payee. The SDK reads the full address from Base and
          checks it. One that is not written throws a <code>ShortAddressError</code> before anything is proved. Payers
          need an SDK release after 0.15.1.
        </li>
        <li>
          <strong>What it shows:</strong> the full address stays on Base for good, and the RPC you read through sees which
          one you looked up.
        </li>
      </ul>

      <h2>Before you ship</h2>
      <p>
        The SDK, the post-quantum verifiers and the move routers were not part of the Kann Audits review, which covered
        the original vault contracts. Read <Link href="/docs/threat-model">security and trust</Link>, start with small
        amounts, and back up every note secret.
      </p>
    </DocsLayout>
  );
}
