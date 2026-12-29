import type { Metadata } from "next";
import Link from "next/link";
import { AppLink } from "@/components/AppLink";
import { DocsLayout } from "@/components/DocsLayout";
import { PQ_MAINNET } from "@/lib/proofSystemCopy";

export const metadata: Metadata = {
  title: "Proofs",
  description:
    "Prove an exact balance, that you hold at least an amount, that you were paid, or what a payroll run paid in total, to one person you choose. What each proof shows, what it hides, and how anyone can check it.",
};

export default function DocsProofsPage() {
  return (
    <DocsLayout
      title="Proofs"
      lede="A proof shows one fact about your private balance to one person you choose. They check it themselves, in their browser, against the live vault."
      glance={[
        { label: "Exact balance", value: "one balance, shown" },
        { label: "At least", value: "a minimum, balance hidden" },
        { label: "Payment", value: "the amount, or a minimum" },
        { label: "Payroll total", value: "a run's total, each pay hidden" },
      ]}
      quickLinks={[
        { href: "/app/disclose", label: "Make a proof" },
        { href: "/verify", label: "Check a proof" },
      ]}
    >
      <h2 id="kinds">Four proofs</h2>
      <p>
        Proofs are made on your device, never go on chain, and can&apos;t be used to move your
        money. Open <AppLink href="/app/disclose">Prove</AppLink> in the app and pick one.
      </p>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Proof</th>
              <th>They see</th>
              <th>They never see</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Exact balance</td>
              <td>The asset, that one amount, and the transaction that made it</td>
              <td>Other balances, history</td>
            </tr>
            <tr>
              <td>At least</td>
              <td>The asset and the minimum you named</td>
              <td>Your real balance, which balances back it, your wallet, history</td>
            </tr>
            <tr>
              <td>Payment</td>
              <td>The asset, the amount or a minimum, and when it landed</td>
              <td>Your balance, your other payments, your wallet</td>
            </tr>
            <tr>
              <td>Payroll total</td>
              <td>The asset, the run&apos;s total, how many payments, and when they landed</td>
              <td>What each person got, their names and addresses, your balance</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h3 id="exact-balance">Exact balance</h3>
      <p>
        Shows one of your private balances exactly, never your total. It points at that
        balance&apos;s record in the vault. A balance that came straight from a deposit names
        your wallet there, so send it to your own Gloam address before you prove it.
      </p>

      <h3 id="at-least">At least (proof of funds)</h3>
      <p>
        Shows you hold at least an amount you name, such as 10,000 USDG. Up to four balances in
        the same asset can back it. If it would take more, combine balances first.
      </p>

      <h3 id="payment">Payment</h3>
      <p>
        Shows that a private payment was made, with the exact amount or only a minimum. Either
        side can make it, and it doesn&apos;t say which side you were on. A payment that was
        spent before it was secured can&apos;t be proved.
      </p>

      <h3 id="payroll-total">Payroll total</h3>
      <p>
        Shows that a run you sent paid exactly a total, such as 21,500 USDG in 5 payments,
        without showing what anyone got. It is for your accountant, an auditor or a tax office.
        On a finished run, choose Prove the total. Deposits, swaps, change and payments sent
        to you can&apos;t be counted, and no payment is counted twice.
      </p>

      <h2 id="made-for-one-person">Made for one person</h2>
      <p>
        You say who a proof is for, like &quot;Acme Bank&quot;, and how long it is good for: 1,
        7 or 30 days. Both are sealed in. Anyone can read a forwarded copy, but it still says
        who it was made for and when it ran out, and changing either breaks it.
      </p>

      <h2 id="check">Check a proof</h2>
      <ol>
        <li>
          Open <Link href="/verify">gloam.trade/verify</Link>. You need no wallet or account.
        </li>
        <li>
          Paste the proof, or open the link you were sent. Proofs start with{" "}
          <code>gloambal1:</code>, <code>gloamfunds1:</code>, <code>gloampay1:</code> or{" "}
          <code>gloamroll1:</code>. The proof sits after the # in a link, so it never reaches a
          server.
        </li>
        <li>Read the verdict, who it was made for, when it expires, and the list of checks.</li>
      </ol>
      <p>
        Your browser checks the maths with Gloam&apos;s published key, that the name, expiry,
        network and vault match what was sealed in, and then the live vault itself. A proof
        reads as verified only when every check passes. If the network can&apos;t be reached,
        the result says so.
      </p>

      <h2 id="snapshot">A proof is a snapshot, not a hold</h2>
      <p>
        A proof shows something true when it was made or checked. It doesn&apos;t lock the
        money, and the holder can spend it a moment later.
      </p>
      <ul>
        <li>
          <strong>Exact balance and payment</strong> show the note was made in the vault, not
          that it is still unspent. A payer can move a payment back until the payee secures it.
        </li>
        <li>
          <strong>Payroll total</strong> shows each payment was made, not that each one was
          secured.
        </li>
        <li>
          <strong>At least</strong> checks that its balances are unspent at the moment you
          check. Check it right before you rely on it.
        </li>
        <li>
          If you lend, ship or advance money, don&apos;t treat a passing check as settlement.
          Take the payment into your own balance, or use an escrow.
        </li>
      </ul>

      <h2 id="limits">Limits worth knowing</h2>
      <ul>
        <li>
          <strong>At least leaves markers.</strong> The proof carries a marker for each balance
          behind it. If you spend one later, whoever holds the proof can see that, and when.
          Before a cash out or swap the app first moves those balances to a fresh one, though
          the timing can still hint at a link.
        </li>
        <li>
          <strong>A payer can count what they sent you.</strong> They made that note&apos;s
          secret, so until you move it they could count it in a proof of their own.
        </li>
        <li>
          <strong>Payment and payroll proofs point at transactions.</strong> The checker can
          find them and see when they landed. They show no amount, and show the sender&apos;s
          wallet only if it paid without Hide my wallet.
        </li>
        <li>
          <strong>A payroll total is a sum, not a staff list.</strong> It doesn&apos;t show who
          was paid, whether they work for you, or whether two payments went to one person.
        </li>
        <li>
          <strong>Up to 32 payments per proof.</strong> A larger run is proven in parts of 16
          to 32, each with its own subtotal. A run of one payment proves that payment, so the
          app warns you.
        </li>
        <li>
          <strong>Payroll totals need the browser that ran the payroll,</strong> which keeps
          each payment&apos;s key encrypted.
        </li>
        <li>
          <strong>Expired is not false.</strong> Ask for a fresh one.
        </li>
      </ul>

      <h2 id="keys">Keys and review</h2>
      <p>
        These are Groth16 proofs, checked off chain{PQ_MAINNET ? " and separate from the proofs the vaults check" : ""}.
        On the mainnets, Base Sepolia and Ethereum Sepolia they use the final keys from the{" "}
        <Link href="/docs/threat-model#ceremony">public ceremony</Link>. On the Robinhood Chain and
        Tempo testnets they use development keys. The circuits were reviewed internally and were
        not part of the <Link href="/security">Kann Audits review</Link>.
      </p>

      <h2 id="developers">In code</h2>
      <p>
        The SDK makes and checks the same proofs. See{" "}
        <Link href="/docs/sdk/reference#proof-text">proofs in the SDK reference</Link>. A
        partner server can check one with{" "}
        <Link href="/docs/partners#proofs">POST /api/v1/proofs/verify</Link>.
      </p>
      <p id="retired-format">
        The older <code>gloamdisc1:</code> format is retired. It reused the proof that every
        deposit publishes, so anyone could copy one. The verifier answers &quot;can&apos;t
        confirm&quot; for it. Ask for an exact balance proof instead.
      </p>
    </DocsLayout>
  );
}
