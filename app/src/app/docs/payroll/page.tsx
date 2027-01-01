import type { Metadata } from "next";
import Link from "next/link";
import { AppLink } from "@/components/AppLink";
import { DocsLayout } from "@/components/DocsLayout";
import { NAMES_PQ_ADDRESS } from "@/lib/gloamNames";
import { SHOW_TESTNETS } from "@/lib/showTestnets";
import { liveMainnetNames } from "@/lib/mainnet";
import { STARKNET_ENABLED } from "@/lib/starknetPrivacy/config";
import { STELLAR_TEAM_MAX } from "@gloamtrade/sdk";
import { STELLAR_LIVE } from "@/lib/stellarLive";
import { PAYROLL_PROOF_MAX } from "@/lib/starknetPrivacy/payroll";
import { STARKNET_DOCS_NAME } from "../starknet/starknetDocs";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";

export const metadata: Metadata = {
  title: "Private payroll",
  description:
    `Pay a whole team privately on ${liveMainnetNames()}: upload a list, pay everyone at once, and nobody sees who got what. List format, imports, schedules and records for your books.`,
};

export default function DocsPayrollPage() {
  return (
    <DocsLayout
      title="Private payroll"
      lede="Pay a whole team from one list, and nobody sees who got what. For anyone who pays people in stablecoins."
      glance={[
        { label: "People per run", value: "Up to 200" },
        { label: "Time", value: "About 8 seconds each" },
        { label: "You pay", value: "The network cost" },
        { label: "The public sees", value: "No names, no amounts" },
      ]}
      quickLinks={[
        { href: "/app/payroll", label: "Open payroll" },
        { href: "#cost", label: "What it costs" },
        { href: "#csv", label: "List format" },
        { href: "#import", label: "Import a pay run" },
        { href: "#schedules", label: "Schedules" },
        { href: "#books", label: "For your books" },
      ]}
    >
      <h2 id="run">Run a payroll</h2>
      <ol>
        <li>
          <strong>Add the money.</strong> In{" "}
          <AppLink href="/app/vault?tab=shield">Add</AppLink>, move the total into your private
          balance. If the vault&apos;s <Link href="/docs/chain#limits">deposit limit</Link> is
          lower than the run, add it in several deposits. Payments have no limit.
          {/* the testnets only while people see them (lib/showTestnets) */}
          {SHOW_TESTNETS && (
            <>
              {" "}To practice first, use <Link href="/docs/testnet">the testnets</Link>.
            </>
          )}
        </li>
        <li>
          <strong>Upload your list</strong> in <AppLink href="/app/payroll">Payroll</AppLink>{" "}
          and pick the currency. Lines with problems are flagged and skipped until you fix
          them.
        </li>
        <li>
          <strong>Press Pay</strong> and keep the tab open. The{" "}
          <a href="#cost">network cost</a> is shown next to your balance first. Keep{" "}
          <Link href="/docs/private-pay#relay">Hide my wallet</Link> on so Gloam sends each
          payment and your wallet stays out of it.
        </li>
        <li>
          <strong>Download the results.</strong> They hold each claim link and a record of
          every payment.
        </li>
      </ol>

      <h2 id="cost">What it costs</h2>
      <p>
        Gloam takes no fee on a run. You pay what the network charges to send it, with about 20% on top in case
        its price moves while the run goes. What is left of that isn&apos;t returned. Cashing out costs the person
        who does it {CASH_OUT_FEE_PERCENT}.
      </p>
      <ul>
        <li>
          <strong>With Hide my wallet on,</strong> the page shows the cost before you pay, in the currency of the
          run. It leaves your private balance first, before anyone is paid, and it is never taken twice, even if the
          tab closes.
        </li>
        <li>
          <strong>With it off,</strong> your own wallet sends each payment and pays the network itself.
        </li>
        <li>
          <strong>What it shows:</strong> one cash out to Gloam&apos;s treasury, with its amount. Your wallet, the
          people and their pay stay out of it. The amount can hint at how many people were paid.
        </li>
        <li>
          <strong>If a run stops,</strong> what you paid keeps sending it for 7 days. After that, resuming it uses
          Gloam&apos;s shared hourly limit.
        </li>
      </ul>

      <h2 id="csv">List format</h2>
      <p>One person per line. A header row is optional.</p>
      <pre>
        <code>{`name,gloam_address,amount
Duke,gloamr2.BMAW...x9Wd,6000
Yomi,,4800
Robin,gloamr2.3mPz...c4Ta,4200`}</code>
      </pre>
      <ul>
        <li>
          <strong>A Gloam address</strong> (<code>gloamr2.</code>, <code>gloamr3.</code> or{" "}
          <code>gloamr1.</code>) is paid directly. The money lands the next time their app is
          open. A short <code>gloamr3.</code> address that doesn&apos;t check out stops the
          run before anything is sent.
        </li>
        <li>
          <strong>A Gloam name</strong>, like <code>@ada</code>, is looked up when you load
          the list. Each row shows the address it points to, and a name nobody holds is
          flagged.
          {NAMES_PQ_ADDRESS ? (
            <>
              {" "}Once its holder adds their post-quantum key to the name, it pays their{" "}
              <code>gloamr2.</code> address.
            </>
          ) : null}
        </li>
        <li>
          <strong>Blank</strong> means a claim link. Anyone with the link can claim it, so
          send each one only to its person. Once claimed, the link is worth nothing.
        </li>
        <li>
          <strong>A 0x address is rejected.</strong> Paying it would show the amount on the
          explorer.
        </li>
        <li>Amounts are in the currency you pick, up to 6 decimals for stablecoins.</li>
      </ul>

      <h2 id="import">Import a pay run</h2>
      <p>
        Press Import from… and pick Deel, Gusto, Rippling, Remote or Request Finance, then the
        CSV it exports. The file is read in your browser and never uploaded.
      </p>
      <ul>
        <li>The amount is net pay, never gross.</li>
        <li>
          Addresses come from your saved contacts and past runs, by exact name. Anyone without
          one gets a claim link. You can change this before the list is used.
        </li>
        <li>
          Currency is never converted. Dollar rows are paid in the dollar stablecoin you pick,
          euro rows in EURC. Other currencies, totals rows, rows with no net pay and, from
          Request Finance, invoices already paid are left out, each with the reason.
        </li>
      </ul>

      <h2 id="schedules">Schedules</h2>
      <p>
        Save a pay list as a schedule: monthly, every two weeks, weekly, or once on a date.
        When payday comes, Payroll shows a reminder with Run now.
      </p>
      <ul>
        <li>
          <strong>It doesn&apos;t pay on its own.</strong> Gloam never holds your keys, so no
          server can pay for you.
        </li>
        <li>
          <strong>Set a cap per run.</strong> If the list grows past it, Pay stays off and
          says why.
        </li>
        <li>
          Pause, edit or delete a schedule at any time. A missed payday stays visible until
          you run it.
        </li>
      </ul>

      <h2 id="books">For your books</h2>
      <p>
        On a paid run, press For your books for a journal entry you can import into QuickBooks
        Online or Xero. It debits your payroll expense account and credits the account that
        holds the stablecoin.
      </p>
      <ul>
        <li>
          It is one total by default. One line per person is a choice, and puts each name and
          net pay in your books. Gloam addresses, claim links and transactions never go in.
        </li>
        <li>
          Dollar stablecoins go in as USD and EURC as EUR. Add an account for the stablecoin
          once: an other current asset in QuickBooks, a current asset in Xero.
        </li>
      </ul>
      <p>
        To show an accountant what a run paid without showing each pay, make a{" "}
        <Link href="/docs/proofs#payroll-total">payroll total proof</Link>.
      </p>

      <h2 id="who-sees">Who sees what</h2>
      <p>
        The public sees private transfers sent by Gloam, with no names and no amounts. Each
        person sees only their own pay. You keep the full record.
      </p>
      <p>
        Two things are still public: what you add to your private balance, and what a person
        later cashes out to a public wallet. Paying from a balance you built up over time
        hides your payroll total too.
      </p>
      {STARKNET_ENABLED && (
        <p>
          <strong>On {STARKNET_DOCS_NAME}</strong> payroll pays up to {PAYROLL_PROOF_MAX}{" "}
          people in one proof, with Gloam&apos;s fee once per proof. The first payment to
          someone shows their private account, and a proof with several first payments shows
          those accounts together. See{" "}
          <Link href="/docs/starknet#payroll">{STARKNET_DOCS_NAME}</Link>.
        </p>
      )}
      {STELLAR_LIVE && (
        <p>
          <strong>On Stellar</strong> payroll pays up to {STELLAR_TEAM_MAX} people in one transaction: all of them are
          paid or none is. It shows about how many people it paid, never who or how much. See{" "}
          <Link href="/docs/stellar#payroll">Stellar</Link>.
        </p>
      )}

      <h2 id="problems">If something goes wrong</h2>
      <ul>
        <li>
          <strong>Closed the tab mid-run?</strong> Open Payroll and press Resume. Gloam checks
          the chain for the payment that was in flight, so nobody is paid twice.
        </li>
        <li>
          <strong>Not enough private balance?</strong> The run pauses. Add money, then resume.
        </li>
        <li>
          <strong>Clearing your browser?</strong> Runs, schedules and claim links are stored
          encrypted in this browser only. Back up from Settings first.
        </li>
      </ul>

      <h2 id="headless">Run payroll from a script</h2>
      <p id="relay">
        With the SDK, build each payment and send it through the Gloam relay, so your wallet
        stays off the record:
      </p>
      <pre>
        <code>{`import { relayIntent } from "@gloamtrade/sdk";

// payment = await buildGloamPayment({ ... })
const hash = await relayIntent(payment.intent);`}</code>
      </pre>
      <p>
        <a href="https://github.com/Olalolo22/gloam-payroll-cli">gloam-payroll-cli</a>, a
        community tool by Olu, does a whole run from a server or a CI job. It reads the same
        list format, resumes without paying anyone twice, and makes a payroll total proof. Its
        author maintains it, not Gloam, so read it before you use real money.
      </p>
    </DocsLayout>
  );
}
