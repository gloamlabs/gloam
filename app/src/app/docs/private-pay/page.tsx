import type { Metadata } from "next";
import Link from "next/link";
import { AppLink } from "@/components/AppLink";
import { DocsLayout } from "@/components/DocsLayout";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";

export const metadata: Metadata = {
  title: "Private payments",
  description:
    "How to pay someone privately with Gloam: Gloam addresses, claim links, payment requests, when a payment is final, and what the Gloam relay does.",
};

export default function DocsPrivatePayPage() {
  return (
    <DocsLayout
      title="Private payments"
      lede="How to pay someone from your private balance, and how to be paid. For anyone using the app."
      glance={[
        { label: "Pay to", value: "A Gloam address, a name or a link" },
        { label: "Fee", value: "Free" },
        { label: "Hidden", value: "The amount and who was paid" },
        { label: "Final", value: "Once the payee secures it" },
      ]}
    >
      <h2 id="pay">Pay someone</h2>
      <p>
        Open <AppLink href="/app/vault?tab=move">Pay</AppLink> and enter who and how
        much. Who can be:
      </p>
      <ul>
        <li>
          <strong>A Gloam address or @name.</strong> Private. The payment is sealed to
          their address, and their app finds and opens it on its own.
        </li>
        <li>
          <strong>Nobody yet: a claim link.</strong> Private. The link holds the money,
          so send it only to its person.
        </li>
        <li>
          <strong>A 0x address or an ENS name.</strong> A public cash out to that wallet:
          the token, the amount and the wallet show on chain, and it costs{" "}
          {CASH_OUT_FEE_PERCENT}.
        </li>
      </ul>
      <p>
        On chain, a private payment shows that one happened, not how much it was or who
        got it. See <Link href="/docs/privacy-model">what stays private</Link>.
      </p>

      <h2 id="secure">When a payment is final</h2>
      <p>
        A private balance is made of notes, and whoever knows a note&apos;s secret can
        spend it. The sender made the secret of the note they send you, so until you
        move the money, they could still take it back.
      </p>
      <p>
        The app does that for you: it moves each payment straight into a fresh note only
        you know. When that lands, the payment is final and shows as secured. With the
        relay on, this needs no gas and no wallet prompt. If it can&apos;t finish, the
        payment shows as not secured yet, the new note is already saved, and the app
        tries again while it is open.
      </p>
      <p>
        If someone else claimed it before you, or the sender took it back, the move
        can&apos;t land and the claim is dropped. Ask the person who sent it.
      </p>

      <h2 id="claim-links">Claim links you sent</h2>
      <p>
        Every link you make is kept under <strong>Sent links</strong>, encrypted in that
        browser. You can see whether the money moved, copy the link again, or take back
        one nobody used. Until taking it back lands on chain, whoever has the link can
        still claim it first.
      </p>

      <h2 id="requests">Ask to be paid</h2>
      <p>
        Under Receive you can make a link or QR that fills in Pay with your address, a
        token and an amount. The payer checks it and confirms. The details sit after the{" "}
        <code>#</code> in the link, which browsers never send to a server. To build these
        links yourself, see <Link href="/docs/agents#fund-link">the link format</Link>.
      </p>

      <h2 id="several-notes">Paying from more than one balance</h2>
      <p>
        One payment spends one note. When no single note covers the amount but several do
        together, the app says so first, then sends a few private payments to the same
        address, one after another. The payee sees one payment. If it stops partway, Pay
        shows what was sent and sends the rest. Amounts and payee stay hidden, but
        payments sent together can be linked by their timing. A claim link always comes
        from one note.
      </p>

      <h2 id="short-addresses">Address formats</h2>
      <ul>
        <li>
          <code>gloamr2.…</code> is the current format, about 1,700 characters. Payments
          to it are sealed twice, with ML-KEM-768 (post-quantum) and P-256.
        </li>
        <li>
          <code>gloamr3.…</code> is its short form, 36 characters. It names where the full
          address is written on Base. The app reads it there and refuses one that
          doesn&apos;t match before anything is proved.
        </li>
        <li>
          <code>gloamr1.…</code> is the older format, sealed with P-256 alone. It keeps
          working.
        </li>
      </ul>
      <p>
        Making a short address writes your full address to Base for good, where anyone can
        read it. It says nothing about who pays it or how much. The app reads it through
        Base&apos;s public RPCs, never through gloam.trade, and that RPC sees which
        address you looked up.
      </p>

      <h2 id="relay">The Gloam relay</h2>
      <p>
        The wallet that sends a transaction is public. With <strong>Hide my wallet</strong>{" "}
        on, which is the default, Gloam sends your private payments, cash outs and payment
        notices from its own account and pays the gas, so your wallet doesn&apos;t appear
        next to them.
      </p>
      <p>
        The relay can&apos;t take or redirect money. Your device makes the proof, and a
        cash out&apos;s destination is locked inside it, so the relay can only send what
        you made or refuse. If it is offline, the app offers to send from your wallet and
        tells you first.
      </p>
    </DocsLayout>
  );
}
