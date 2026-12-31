import { X_HANDLE, X_URL } from "@/lib/gloamX";
import type { Metadata } from "next";
import { AppLink } from "@/components/AppLink";
import { ArticleLayout } from "@/components/blog/ArticleLayout";
import { ArrowUpRight } from "@/components/ui/ArrowUpRight";
import { PQ_MAINNET_NAMES } from "@/lib/proofSystemCopy";
import { SOLANA_RINGS_ENABLED } from "@/lib/solanaRings/config";

const title = "Private money that stays private after quantum computers";
const description =
  "US agencies say pairing-based cryptography should be mitigated immediately. What that means for private money, and what changed in Gloam's vaults on 9 December.";

export const metadata: Metadata = {
  title,
  description,
  alternates: { canonical: "/blog/private-after-quantum" },
  authors: [{ name: "Duke", url: "https://x.com/dukedotsol" }],
  openGraph: {
    title,
    description,
    url: "/blog/private-after-quantum",
    siteName: "Gloam",
    type: "article",
    publishedTime: "2026-12-03",
    modifiedTime: "2026-12-31",
    authors: ["https://x.com/dukedotsol"],
  },
  twitter: {
    card: "summary_large_image",
    title,
    description,
    site: X_HANDLE,
    creator: "@dukedotsol",
  },
};

const GLANCE = [
  { k: "Proofs", v: "Hash-based" },
  { k: "Payments sealed with", v: "ML-KEM-768 and P-256" },
  { k: "Live since", v: "9 December 2026" },
  { k: "Where", v: "Every EVM mainnet" },
];

export default function PrivateAfterQuantumPost() {
  return (
    <ArticleLayout
      slug="private-after-quantum"
      lede={
        <p>
          On 30 December, US agencies said which cryptography has to go first. Pairings, the math
          many private apps use to check a proof, are in that group. Gloam&apos;s new vaults
          dropped them three weeks earlier. Here&apos;s what changed, what hasn&apos;t, and the
          one move that&apos;s yours.
        </p>
      }
      facts={GLANCE}
      sources={{
        title: "Sources",
        items: [
          {
            label: "CISA: joint statement on post-quantum cryptography, 30 December 2026",
            href: "https://www.cisa.gov/news-events/news/usg-follow-joint-statement-post-quantum-cryptography",
          },
          {
            label: "NIST: accelerating the cryptographic algorithm transition",
            href: "https://csrc.nist.gov/News/2026/accelerating-cryptographic-algorithm-transition",
          },
          {
            label: "NIST IR 8547: the earlier dates, 2030 and 2035",
            href: "https://nvlpubs.nist.gov/nistpubs/ir/2026/NIST.IR.8547.pdf",
          },
          {
            label: "Ethereum Foundation: BN254 security warning",
            href: "https://blog.ethereum.org/2026/12/06/bn254-security-warning",
          },
          { label: "NIST FIPS 203: the ML-KEM standard", href: "https://csrc.nist.gov/pubs/fips/203/final" },
        ],
      }}
      actions={
        <>
          <AppLink href="/app" className="btn btn-ink">
            Open the app
          </AppLink>
          <a href={X_URL} target="_blank" rel="noreferrer" className="btn btn-quiet">
            Follow {X_HANDLE} <ArrowUpRight />
          </a>
        </>
      }
    >
      <h2>What the US government said</h2>
      <p>
        On 30 December 2026 the NSA, CISA, NIST and two other US offices published a joint
        statement. It lists pairing-based cryptography among the most
        vulnerable kinds in use, and says it &ldquo;should be mitigated immediately.&rdquo;
      </p>
      <p>
        Curves such as P-256 and Ed25519 come next. NIST deprecated them the same day and will
        disallow them after 31 December 2027. Its October plan had allowed them until 2035.
      </p>
      <p>
        The reason they gave is new mathematics, not a finished quantum computer. The statement
        doesn&apos;t mention blockchains or private payments, but many of them rest on the same
        math. On 6 December the Ethereum Foundation had already said that BN254, the pairing curve
        our first vaults used, should be treated as insecure against ordinary computers too.
      </p>

      <h2>Why it matters more for private money</h2>
      <p>
        A private payment on a public chain needs two things to hold: the seal on its details, and
        the proof that says the money is real.
      </p>
      <p>
        If the seal breaks, old payments can be read. Anyone can save encrypted data today and open
        it years later, which is called harvest now, decrypt later. If the proof system breaks,
        someone could forge a new proof and take money that isn&apos;t theirs. A forged proof
        wouldn&apos;t reveal who paid whom, because the proofs hold nothing about you to pull out.
      </p>

      <h2>What changed on 9 December</h2>
      <p>
        <strong>The proofs.</strong> Gloam&apos;s vaults on{" "}
        {PQ_MAINNET_NAMES || "every EVM mainnet"} now check hash-based proofs. They use no pairings
        and need no trusted setup.
      </p>
      <p>
        <strong>The seal.</strong> A payment to a Gloam address carries a sealed note: what the
        person you paid needs to open their money. Notes to new Gloam addresses are sealed twice,
        with ML-KEM-768, the post-quantum standard NIST published as FIPS 203, and with P-256.
        Opening one means breaking both. The app, the SDK and the MCP server all do this.
      </p>
      <p>
        <strong>Your balance</strong> was never guarded by a public key. It&apos;s a commitment: a
        hash of a secret only you hold, together with the amount and the token. Spending it means
        proving you know that secret.
      </p>

      <h2>What hasn&apos;t changed</h2>
      <ul>
        <li>
          <strong>Old vaults.</strong> Money added before 9 December stays there until its owner
          moves it. Those vaults still check pairing proofs.
        </li>
        <li>
          <strong>Older notes and addresses.</strong> A note keeps the encryption it was sent with,
          and a payment to an older Gloam address is still sealed with P-256 alone.
        </li>
        <li>
          <strong>Proofs you share.</strong> These still use pairings. They&apos;re checked off
          chain and can&apos;t move money.
        </li>
        <li>
          <strong>The networks.</strong> Each one still signs transactions its own way. That part is
          theirs to change.
        </li>
        <li>
          <strong>Other networks.</strong> Starknet doesn&apos;t use these vaults. Every move there
          is checked by a STARK proof, which rests on hashes.
          {SOLANA_RINGS_ENABLED && " Solana doesn’t either: private payments there run on Helius Privacy Rings."}
        </li>
      </ul>
      <p>
        We won&apos;t call Gloam quantum-proof, and nobody honest can yet. We&apos;d rather tell you
        exactly what holds and what doesn&apos;t.
      </p>

      <h2>The move that&apos;s yours</h2>
      <p>
        If you added money before 9 December, open the app and press{" "}
        <strong>Move to the new vault</strong> on the Vault home. Only you can start it. Keep the
        page open while it runs: a balance made of several notes moves one note at a time.
      </p>
      <p>
        The old vault takes its usual 0.5% cash-out fee on the way out, and the amounts that move
        are public, like any cash out. If you added money after 9 December, there&apos;s nothing to
        move.
      </p>
      <p>
        Your salary, your savings and who you pay should stay private for decades, not until the
        next breakthrough. That&apos;s why we moved when the first warning came, not when the
        deadline did.
      </p>
    </ArticleLayout>
  );
}
