import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import { STELLAR_PRIVACY, STELLAR_TEAM_MAX } from "@gloamtrade/sdk";
import { AppLink } from "@/components/AppLink";
import { DocsLayout } from "@/components/DocsLayout";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { STELLAR_EXIT_FACTORY, STELLAR_LIVE, STELLAR_MCP_FROM, STELLAR_SDK_FROM, STELLAR_VAULT } from "@/lib/stellarLive";
import { STELLAR_NETS } from "@/lib/stellarNet";
import { PAYROLL_MAX_ROWS } from "@/lib/stellarPrivate/payroll";

export const metadata: Metadata = {
  title: "Stellar",
  description:
    "Gloam on Stellar: a private USDC balance in Gloam's own vault, private payments, payroll for a whole team in one transaction, what is public and what is hidden, fees, the SDK and the MCP tools.",
};

const contract = (id: string) => `${STELLAR_NETS.mainnet.explorer}/contract/${id}`;

export default function DocsStellarPage() {
  // The page answers 404 until Stellar mainnet is on (lib/stellarLive).
  if (!STELLAR_LIVE || !STELLAR_VAULT) notFound();
  const v = STELLAR_VAULT;
  const contracts: [string, string][] = [
    ["Vault", v.contract],
    ["Verifier, adding", v.verifiers.shield],
    ["Verifier, paying", v.verifiers.transfer],
    ["Verifier, paying from two notes", v.combine],
    ...(v.payroll ? ([["Verifier, payroll", v.payroll]] as [string, string][]) : []),
    ["Verifier, cashing out", v.verifiers.unshield],
    ...(STELLAR_EXIT_FACTORY ? ([["Cash outs to other networks", STELLAR_EXIT_FACTORY]] as [string, string][]) : []),
  ];
  return (
    <DocsLayout
      title="Stellar"
      lede="Gloam on Stellar runs on Gloam's own vault. Pay one person or a whole team in USDC: nobody sees who paid, who was paid or how much."
      glance={[
        { label: "Network", value: "Stellar" },
        { label: "Vault", value: "Gloam's own" },
        { label: "Asset", value: "USDC" },
        { label: "Proofs", value: "On your device" },
      ]}
      quickLinks={[
        { href: "#privacy", label: "What is public" },
        { href: "#payroll", label: "Payroll" },
        { href: "#fees", label: "What it costs" },
        { href: "#contracts", label: "Contracts" },
      ]}
    >
      <h2 id="what">What it is</h2>
      <p>
        A Soroban contract that holds USDC and keeps private balances, the same design as Gloam&apos;s vaults on the
        other networks. Every move carries a hash-based proof made on your device, with no trusted setup, and the
        contract checks it before anything changes. The contracts are open source, in{" "}
        <a href="https://github.com/gloamlabs/gloam-stellar">gloam-stellar</a>.
      </p>
      <p>
        <strong>Before you use it:</strong> the Stellar vault and its proof verifiers have had no outside review. Our own
        review is all they have had so far.
      </p>

      <h2 id="account">Your private account</h2>
      <p>
        It comes from your Gloam key: a browser wallet signs a fixed text, or a Gloam wallet opens it with its passkey or
        backup code. The same wallet, passkey or code opens the same account on any device. Any Stellar wallet can add
        money to it, and Gloam&apos;s relay sends its payments, so no public account of yours appears in them.
      </p>

      <h2 id="privacy">What is public and what is hidden</h2>
      <p>Hidden:</p>
      <ul>
        {STELLAR_PRIVACY.hidden.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
      <p>Public:</p>
      <ul>
        {STELLAR_PRIVACY.visible.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
      <p>{STELLAR_PRIVACY.issuer}</p>

      <h2 id="accept">Accept what you are paid</h2>
      <p>{STELLAR_PRIVACY.accept} The app shows what is waiting under Receive.</p>

      <h2 id="payroll">Payroll, claim links and requests</h2>
      <p>
        <strong>Payroll</strong> pays up to {STELLAR_TEAM_MAX} people in one transaction with one proof: all of them are
        paid or none is. A run takes up to {PAYROLL_MAX_ROWS} people. A row with no private address gets a claim link. See{" "}
        <Link href="/docs/payroll">private payroll</Link>.
      </p>
      <p>
        <strong>Claim links</strong> (<code>gloam.trade/c#xlm=...</code>) pay someone with no account yet. The link is the
        money: whoever opens it first can claim it. Until then you can take it back.
      </p>
      <p>
        <strong>Payment requests</strong> are links that fill in Pay with your private address and an amount. Nothing
        about a request goes on chain.
      </p>

      <h2 id="fees">What it costs</h2>
      <ul>
        <li>Private payments and payroll are free. Gloam&apos;s relay pays the network fee, so you need no XLM for them.</li>
        <li>Adding money is free on Gloam&apos;s side. Your Stellar wallet pays its own network fee.</li>
        <li>Cashing out costs {CASH_OUT_FEE_PERCENT} of the amount, kept by the vault.</li>
        {STELLAR_EXIT_FACTORY && <li>Cashing out to another network adds Circle&apos;s fee, shown before you confirm.</li>}
      </ul>

      <h2 id="networks">From and to other networks</h2>
      <p>
        USDC comes in from the networks Circle&apos;s CCTP serves, to your own Stellar wallet first, then into your
        private balance.
        {STELLAR_EXIT_FACTORY
          ? " A cash out can go to one of those networks too: it leaves through a one-time contract that can only send it to the address you named."
          : ""}{" "}
        Both ways are public, except which private account a cash out came from.
      </p>

      <h2 id="proofs">Proofs</h2>
      <p>
        You can prove that you hold at least an amount, or that a payment was made, to one person you name. They check it
        at <Link href="/verify">/verify</Link>. See <Link href="/docs/proofs">proofs</Link>.
      </p>

      <h2 id="not-yet">Not on Stellar</h2>
      <p>Private swaps, agent top-ups and public sends.</p>

      <h2 id="agents">SDK and MCP tools</h2>
      <p>
        <code>@gloamtrade/sdk</code> from {STELLAR_SDK_FROM} opens the same private account the app opens, at{" "}
        <code>@gloamtrade/sdk/stellar</code>. It needs <code>@stellar/stellar-sdk</code> next to it.
      </p>
      <pre>
        <code>{`import { privateKeyToAccount } from "viem/accounts";
import { openStellarAccount, stellarBalance, acceptStellarPayments, payStellarPrivately, payStellarTeam, cashOutStellar, stellarAmount } from "@gloamtrade/sdk/stellar";

const account = await openStellarAccount({ wallet: privateKeyToAccount(key) });
await stellarBalance(account);                    // { balance, waiting }
await acceptStellarPayments(account);             // what waits can be taken back until this
await payStellarPrivately(account, { to: "gs1....", amount: stellarAmount("2.5") });
await payStellarTeam(account, { payments });      // up to ${STELLAR_TEAM_MAX} people, one transaction
await cashOutStellar(account, { to: "G...", amount: stellarAmount("1") });`}</code>
      </pre>
      <p>
        <code>@gloamtrade/mcp</code> from {STELLAR_MCP_FROM} has the <code>gloam_stellar_*</code> tools: info, balance,
        accept, pay, pay a team and cash out. Spending limits name the network <code>stellar-mainnet</code>. See{" "}
        <Link href="/docs/agents#stellar">agents</Link>.
      </p>

      <h2 id="contracts">Contracts</h2>
      <ul>
        {contracts.map(([name, id]) => (
          <li key={id}>
            <strong>{name}</strong>,{" "}
            <a href={contract(id)}>
              <code>{id}</code>
            </a>
          </li>
        ))}
      </ul>
      <p>
        The vault&apos;s code can&apos;t be changed, and there is no admin withdraw. Its owner, an account that needs two
        keys, can close deposits at once. Raising a limit or a fee waits three days in public first.
      </p>

      <h2 id="try">Try it</h2>
      <p>
        In the app, pick Stellar in the network menu, open your private account, then add, pay or cash out in the{" "}
        <AppLink href="/app/vault">Vault</AppLink>.
      </p>
    </DocsLayout>
  );
}
