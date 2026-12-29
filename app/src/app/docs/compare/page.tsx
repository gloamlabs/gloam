import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { DocsLayout } from "@/components/DocsLayout";
import { liveMainnetNames } from "@/lib/mainnet";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { PQ_MAINNET } from "@/lib/proofSystemCopy";
import { SWAPS_PAUSED_SENTENCE, swapsPausedForMove } from "@/lib/vaultSwap";
import { RINGS_PRIVACY_NOTE, SOLANA_NAME, SOLANA_RINGS_ENABLED, SOLANA_RINGS_NETWORK } from "@/lib/solanaRings/config";
import { STARKNET_ENABLED } from "@/lib/starknetPrivacy/config";
import { SITE_MAINNET_NAMES } from "@/lib/siteMainnets";
import { STARKNET_DOCS_NAME, STARKNET_DOCS_NOTE } from "../starknet/starknetDocs";

/** Gloam itself runs on Helius Privacy Rings on Solana mainnet once its Solana flag is on (lib/solanaRings/config). */
const RINGS_ON_MAINNET = SOLANA_RINGS_ENABLED && SOLANA_RINGS_NETWORK === "mainnet";

/** The mainnets with a pool in, as words: Base and Ethereum join once theirs are (lib/mainnet.ts). */
const MAINNETS = liveMainnetNames();
/** Nullmask's own pages and audit report, checked on 25 and 26 October 2026. */
const NM = {
  privacyPolicy: "https://app.nullmask.io/privacy",
  terms: "https://app.nullmask.io/terms",
  docsPrivacy: "https://nullmask.io/docs/privacy",
  docsSecurity: "https://nullmask.io/docs/security",
  docsStart: "https://nullmask.io/docs/getting-started",
  docsNetworks: "https://nullmask.io/docs/networks",
  docsFees: "https://nullmask.io/docs/fees",
  docsGas: "https://nullmask.io/docs/gas",
  docsChecks: "https://nullmask.io/docs/deposit-checks",
  docsSend: "https://nullmask.io/docs/send",
  audits: "https://github.com/nullmask-io/contract-audits",
};

function Src({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

export const metadata: Metadata = {
  title: "How Gloam compares",
  alternates: { canonical: "/docs/compare" },
  description:
    "Why a payment needs no key holder, and how Gloam compares with Zama, Arcium, Tempo Zones, Helius Privacy, Railgun and Nullmask: who can see your payments, what a breach exposes, and where each one wins.",
};

export default function DocsComparePage() {
  return (
    <DocsLayout
      title="How Gloam compares"
      lede="How Gloam differs from other privacy projects, who can see your payments in each, and where each one is better. For anyone choosing between them."
      glance={[
        { label: "Who holds a key", value: STARKNET_ENABLED ? "only you; on Starknet an auditor key can read" : "only you" },
        {
          label: "Proofs made",
          value: `${SOLANA_RINGS_ENABLED ? "on your device; on Solana, by Helius's prover" : "on your device"}${STARKNET_ENABLED ? "; on Starknet, by Starkscan's prover" : ""}`,
        },
        { label: "Networks", value: `${SITE_MAINNET_NAMES} (mainnet)` },
        { label: "New cryptography", value: "none, by design" },
      ]}
      quickLinks={[
        { href: "#table", label: "Side by side" },
        { href: "#behind", label: "Where Gloam is behind" },
        { href: "/docs/privacy-model", label: "What stays private" },
      ]}
    >
      <h2 id="two-jobs">Who holds the key</h2>
      <p>
        A sealed auction or a private lending pool works on many people&apos;s hidden data at once, so
        networks like Zama and Arcium use a committee of nodes that hold the keys together. A
        payment has one owner. That owner can prove it is valid on their own device, and nobody
        else ever needs a key. That is how Gloam&apos;s vault works.
      </p>
      <p id="breach">
        It matters when something is breached. If a committee or an operator is, everyone who used
        it can be exposed, past payments included. If one owner&apos;s device is, one person is.
        {SOLANA_RINGS_ENABLED && (
          <>
            {" "}
            Gloam on Solana is an exception: see <a href="#solana">{SOLANA_NAME}</a>.
          </>
        )}
        {STARKNET_ENABLED && (
          <>
            {" "}
            {SOLANA_RINGS_ENABLED ? "So is Gloam on Starknet" : "Gloam on Starknet is an exception"}: see{" "}
            <a href="#starknet">{STARKNET_DOCS_NAME}</a>.
          </>
        )}
      </p>
      <p>
        Gloam doesn&apos;t invent new maths. See{" "}
        <Link href="/docs/privacy-model#whats-new">what is new and what is not</Link>.
      </p>

      <h2 id="table">Side by side</h2>
      <p>
        &quot;Not found&quot; means we did not find it in their public docs as
        of October 2026. It does not mean it cannot be built.
      </p>
      <div className="overflow-x-auto">
        <table className="min-w-[920px] [&_th]:whitespace-normal">
          <thead>
            <tr>
              <th>Product</th>
              <th>Who can see your payments</th>
              <th>If they are hacked</th>
              <th>Live on Tempo or Robinhood Chain</th>
              <th>Prove one fact to one person</th>
              <th>Private payroll</th>
              <th>Agent payments</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <strong>Gloam</strong>
              </td>
              <td>Only you</td>
              <td>One person is exposed</td>
              <td>Yes, mainnet on both</td>
              <td>Yes, a proof for one reader that expires</td>
              <td>Yes, with a payroll total proof</td>
              <td>Yes: x402, an MPP method, MCP</td>
            </tr>
            <tr>
              <td>Zama</td>
              <td>A 13-node committee shares one global key</td>
              <td>Everyone, past data included</td>
              <td>Not found</td>
              <td>Decryption rights for a value</td>
              <td>Not found</td>
              <td>Not found</td>
            </tr>
            <tr>
              <td>Arcium</td>
              <td>A node cluster, private while one node stays honest</td>
              <td>Everyone on that cluster, if every node falls</td>
              <td>Not found (Solana)</td>
              <td>Not found</td>
              <td>Not found</td>
              <td>Not found</td>
            </tr>
            <tr>
              <td>Tempo Zones</td>
              <td>The zone operator sees everything in the zone</td>
              <td>Everyone in the zone</td>
              <td>Tempo, limited preview</td>
              <td>Not found</td>
              <td>Not found</td>
              <td>Not found</td>
            </tr>
            <tr>
              <td>Helius Privacy</td>
              <td>Helius&apos;s server receives the full secret inputs, amounts included</td>
              <td>Whatever reached the server</td>
              <td>{RINGS_ON_MAINNET ? "Not found (Solana)" : "Not found (Solana devnet)"}</td>
              <td>Not found</td>
              <td>Not found</td>
              <td>Not found</td>
            </tr>
            <tr>
              <td>Railgun</td>
              <td>Only you</td>
              <td>One person is exposed</td>
              <td>Not found (Ethereum and L2s)</td>
              <td>Viewing keys that show your whole history</td>
              <td>Not found</td>
              <td>Not found</td>
            </tr>
            <tr>
              <td>Nullmask</td>
              <td>
                You and Nullmask: its servers hold the account keys that read balances and history (
                <Src href={NM.docsPrivacy}>docs</Src>)
              </td>
              <td>
                Every account&apos;s balance and history; the keys it holds cannot spend (
                <Src href={NM.docsSecurity}>docs</Src>)
              </td>
              <td>
                Robinhood Chain, named in its audit report (<Src href={NM.audits}>October 2026</Src>)
              </td>
              <td>Not found</td>
              <td>Not found</td>
              <td>Not found</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2 id="each">Gloam and each of them</h2>

      <h3>Zama</h3>
      <p>
        Fully homomorphic encryption: tokens stay encrypted and a coprocessor network computes on
        them. <strong>Where they win:</strong> computing on shared data, like sealed auctions and
        lending. <strong>Where Gloam differs:</strong> no committee and no global key.
      </p>

      <h3>Arcium</h3>
      <p>
        Multi-party computation on Solana. Data stays private while at least one node in the
        cluster stays honest, and an authority admits clusters. <strong>Where they win:</strong>{" "}
        private shared state on Solana. <strong>Where Gloam differs:</strong> no cluster to trust,
        and it runs on {MAINNETS}.
      </p>

      <h3>Tempo Zones</h3>
      <p>
        Operator-run private chains on Tempo, in a limited preview. The operator sees everything
        inside its zone, and deposits and withdrawals are public. <strong>Where they win:</strong>{" "}
        enterprises that want an operator in the loop. <strong>Where Gloam differs:</strong>{" "}
        self-custody with no operator, open to anyone a Zone does not serve.
      </p>

      <h3>Helius Privacy</h3>
      <p>
        Helius Privacy is on Solana {RINGS_ON_MAINNET ? "mainnet, through Privacy Rings" : "devnet"}. Helius&apos;s server generates the
        proofs, so it receives the full secret inputs, amounts included.
      </p>
      <p>
        <strong>Where they win:</strong> speed on weak phones, and reach on
        Solana. <strong>Where Gloam differs:</strong>{" "}
        {SOLANA_RINGS_ENABLED ? (
          <>
            on {MAINNETS}, proofs are made on your device, never on our servers. On Solana, Gloam itself runs on
            Helius Privacy Rings (below).
          </>
        ) : (
          <>proofs are made on your device, never on our servers.</>
        )}
      </p>

      {SOLANA_RINGS_ENABLED && (
        <>
          <h3 id="solana">Gloam on {SOLANA_NAME}</h3>
          <p>
            On Solana, Gloam runs on Helius Privacy Rings, with its own account
            layer on top. {RINGS_PRIVACY_NOTE} The proof is made by Helius&apos;s
            prover, in an attested enclave, not on your device. Everything else
            on this page about Gloam means the vault on {MAINNETS}. See{" "}
            <Link href="/docs/chain#solana">{SOLANA_NAME}</Link>.
          </p>
        </>
      )}

      {STARKNET_ENABLED && (
        <>
          <h3 id="starknet">Gloam on {STARKNET_DOCS_NAME}</h3>
          <p>
            On Starknet, Gloam runs on Starknet&apos;s own privacy pool, with
            its own account layer on top. {STARKNET_DOCS_NOTE} So there, a key
            other than yours can read your private activity: the pool&apos;s
            auditor key, which cannot spend. Everything else on this page about
            Gloam means the vault on {MAINNETS}. See{" "}
            <Link href="/docs/starknet">{STARKNET_DOCS_NAME}</Link>.
          </p>
        </>
      )}

      <h3>Railgun</h3>
      <p>
        The closest to Gloam in design: client-side zero-knowledge proofs, on Ethereum and L2s. It
        holds about $113M and charges 0.25% in and out. <strong>Where they win:</strong> years live,
        a far bigger crowd of notes, and more external audits. <strong>Where Gloam differs:</strong>{" "}
        proofs for one reader that expire, payroll total proofs, agent payments, and {MAINNETS}.
      </p>

      <h3 id="nullmask">Nullmask</h3>
      <p>
        Nullmask keeps a private balance in a pool contract. Its docs list
        Ethereum and Base (<Src href={NM.docsNetworks}>networks</Src>), and its
        October 2026 audit report also names BNB Chain and Robinhood Chain. Its
        servers create and keep each user&apos;s viewing and receiving keys and
        prepare the proofs (<Src href={NM.privacyPolicy}>privacy policy</Src>).
        Its docs say it protects activity &quot;from outside observers, not
        from the operator&quot; (<Src href={NM.docsPrivacy}>what stays private</Src>).
      </p>
      <p>
        <strong>Where they win:</strong> signing one message restores the
        account on any device (<Src href={NM.docsStart}>getting started</Src>),
        and the user docs are
        short and plain. <strong>Where Gloam differs:</strong> the keys and the
        proofs stay on your device, so there is no operator that can read a
        balance, the vault cannot be upgraded, and nobody can pause withdrawals.
      </p>
      <p>Checked on 25 and 26 October 2026, from Nullmask&apos;s own pages and its audit report.</p>
      <div className="overflow-x-auto">
        <table className="md:min-w-[720px] [&_th]:whitespace-normal">
          <thead>
            <tr>
              <th />
              <th>Nullmask</th>
              <th>Gloam today</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Keys and proofs</td>
              <td>
                Viewing and receiving keys made and kept on its servers, which also prepare the
                proofs (<Src href={NM.privacyPolicy}>privacy policy</Src>)
              </td>
              <td>
                Keys made and kept on your device, and proofs made there too (
                <Link href="/verify#keys">what Gloam can&apos;t see</Link>)
              </td>
            </tr>
            <tr>
              <td>Upgrades and pausing</td>
              <td>
                Upgradeable by a 2-of-3 Safe (<Src href={NM.audits}>audit</Src>). Its terms allow
                upgrades at once and without notice, and pausing withdrawals with no maximum length
                (<Src href={NM.terms}>terms 8.3 to 8.4</Src>)
              </td>
              <td>
                No proxy and no upgrade. No pause. A rule change waits 3 days in public (
                <Link href="/verify#contracts">contracts</Link>)
              </td>
            </tr>
            <tr>
              <td>Reviews and circuits</td>
              <td>
                External audit of the contracts (4irelabs, October 2026). It says the Noir circuits
                were not provided and were out of scope. The circuits are not published (
                <Src href={NM.audits}>audits</Src>)
              </td>
              <td>
                External review of the vault contracts (Kann Audits,{" "}
                <Link href="/security">report, 1 November 2026</Link>), with no Critical, High or Medium
                issues found. The swap routers and circuits were not part of it
                {PQ_MAINNET ? ", nor the post-quantum verifiers, which have no outside review yet" : ""}. The circuits are
                public in the repo
              </td>
            </tr>
            <tr>
              <td>Fees</td>
              <td>
                0.5% to deposit, 0.5% to withdraw, private transfers free, plus a network fee (
                <Src href={NM.docsFees}>fees</Src>)
              </td>
              <td>Direct deposits and private payments free; {CASH_OUT_FEE_PERCENT} to cash out</td>
            </tr>
            <tr>
              <td>Gas</td>
              <td>
                Paid in ETH from a separate gas balance, then from private ETH (
                <Src href={NM.docsGas}>gas</Src>)
              </td>
              <td>Your wallet pays to deposit. The Gloam relay pays for the sends and cash outs it submits</td>
            </tr>
            <tr>
              <td>Deposits</td>
              <td>
                Screened before they are credited. Most take minutes, some up to 24 hours, a few
                longer (<Src href={NM.docsChecks}>deposit checks</Src>)
              </td>
              <td>The depositing wallet is checked against the OFAC list and Chainalysis&apos;s sanctions oracle before you sign. Credited when it lands</td>
            </tr>
            <tr>
              <td>Paying someone new</td>
              <td>
                Becomes a withdrawal: the address, asset and amount are public (
                <Src href={NM.docsSend}>send</Src>)
              </td>
              <td>A claim link: the money stays in the vault until they claim it into a note of their own</td>
            </tr>
            <tr>
              <td>A new device</td>
              <td>
                One signature restores the account (<Src href={NM.docsStart}>getting started</Src>)
              </td>
              <td>
                Turn on recovery: an encrypted backup your wallet signature or passkey opens. Keys
                from one signature are planned
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <h3>Others worth knowing</h3>
      <ul>
        <li>
          <strong>Payy</strong> ($6M seed) runs a private stablecoin wallet and
          a Visa card on its own ZK chain. Where they win: consumer users and a
          card today.
        </li>
        <li>
          <strong>Cloak</strong> is a client-side ZK pool with payroll, on
          Solana.
        </li>
      </ul>

      <h2 id="behind">Where Gloam is behind</h2>
      <ul>
        <li>
          <strong>It is young.</strong> Gloam went live on mainnet on 21 October 2026, with deposit
          limits on what the vaults take.
          {PQ_MAINNET && " Its post-quantum vaults are newer still: 9 December 2026."}
        </li>
        <li>
          <strong>Outside review covers the original vault contracts only.</strong> See{" "}
          <Link href="/docs/threat-model#reviews">what has been reviewed</Link>.
        </li>
        <li>
          <strong>A small crowd.</strong> The vaults are new, so there are few notes to hide among.
          Treat unlinkability as weak for now.
        </li>
        <li>
          <strong>Swap amounts are public.</strong> A{" "}
          <Link href="/docs/private-swaps">private swap</Link> hides who swapped, not the tokens or
          the amounts.{swapsPausedForMove() && ` ${SWAPS_PAUSED_SENTENCE}`}
        </li>
        <li>
          <strong>Proofs can be forwarded.</strong> A copy still says who it was for and when it
          expired. A mode where only the named reader can be convinced is planned.
        </li>
      </ul>
    </DocsLayout>
  );
}
