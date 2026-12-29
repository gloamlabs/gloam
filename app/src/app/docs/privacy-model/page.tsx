import type { Metadata } from "next";
import Link from "next/link";
import { AppLink } from "@/components/AppLink";
import { DocsLayout } from "@/components/DocsLayout";
import { FlowDiagram } from "@/components/docs/FlowDiagram";
import { CHAINALYSIS_ORACLE_ADDRESS, ORACLE_DEADLINE_MS } from "@/lib/sanctionsOracle";
import { SCREEN_LIST_INFO } from "@/lib/screening";
import { RINGS_PRIVACY_NOTE, SOLANA_NAME, SOLANA_RINGS_ENABLED } from "@/lib/solanaRings/config";
import { STARKNET_ENABLED } from "@/lib/starknetPrivacy/config";
import { STELLAR_PRIVACY_NOTE } from "@gloamtrade/sdk";
import { STELLAR_LIVE } from "@/lib/stellarLive";
import { STARKNET_DOCS_NAME, STARKNET_DOCS_NOTE } from "../starknet/starknetDocs";

export const metadata: Metadata = {
  title: "What stays private",
  description:
    "What an explorer still shows when you use Gloam, what stays hidden on each network, how to make a cash out harder to link, and what we will not promise.",
};

export default function DocsPrivacyPage() {
  return (
    <DocsLayout
      title="What stays private"
      lede="What other people can see when you use Gloam, and what they can't. Money going in and out is public. What happens in between is not."
      glance={[
        { label: "Adding money", value: "Public" },
        { label: "Private payment", value: "Amount and people hidden" },
        { label: "Private swap", value: "Who is hidden, amounts public" },
        { label: "Cashing out", value: "Public" },
      ]}
    >
      <h2 id="how-it-works">How it works</h2>
      <FlowDiagram
        title="Add, pay, cash out"
        steps={[
          {
            n: "1",
            title: "You add money",
            body: "Your tokens go into a shared vault. The chain records your address, the amount and a fingerprint of your note.",
          },
          {
            n: "2",
            title: "You keep a note",
            body: "Your browser stores the secret behind that fingerprint. Whoever knows it can spend the note. Lose it with no backup and the money is lost.",
          },
          {
            n: "3",
            title: "You pay or swap",
            body: "A proof made on your device shows you own some note in the vault, not which one.",
          },
          {
            n: "4",
            title: "You cash out",
            body: "Another proof releases money to a public wallet. Nothing on chain points back to the deposit it came from.",
          },
        ]}
      />

      <h2 id="public">What the public sees</h2>
      <p>This is what an explorer shows for the Gloam vault on the EVM networks:</p>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Action</th>
              <th>Public</th>
              <th>Hidden</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Add money</td>
              <td>Your address, the token and the amount</td>
              <td>What you do with it next</td>
            </tr>
            <tr>
              <td>Hold</td>
              <td>The vault&apos;s total</td>
              <td>How much of it is yours</td>
            </tr>
            <tr>
              <td>Private payment</td>
              <td>That one happened, and when</td>
              <td>Who paid whom, and how much</td>
            </tr>
            <tr>
              <td>
                <Link href="/docs/private-swaps">Private swap</Link>
              </td>
              <td>Both tokens, both amounts, and when</td>
              <td>Who swapped, which balance it came from, where the output goes next</td>
            </tr>
            <tr>
              <td>Cash out</td>
              <td>The token, the amount and the address it goes to</td>
              <td>Which deposit it came from</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        The wallet that sends each transaction is public too. With{" "}
        <Link href="/docs/private-pay#relay">Hide my wallet</Link> on, that is Gloam&apos;s relay
        and not you.
      </p>

      {SOLANA_RINGS_ENABLED && (
        <>
          <h3 id="solana">On {SOLANA_NAME}</h3>
          <p>
            Gloam on Solana runs through Helius Privacy Rings, not the Gloam vault. {RINGS_PRIVACY_NOTE} See{" "}
            <Link href="/docs/chain#solana">{SOLANA_NAME}</Link>.
          </p>
        </>
      )}

      {STARKNET_ENABLED && (
        <>
          <h3 id="starknet">On {STARKNET_DOCS_NAME}</h3>
          <p>
            Gloam on Starknet runs on Starknet&apos;s own privacy pool, not the Gloam vault. {STARKNET_DOCS_NOTE}{" "}
            Registering an account stores its viewing key encrypted to the
            pool&apos;s auditor key, for authorized inspection; that key cannot
            spend. See <Link href="/docs/starknet#privacy">{STARKNET_DOCS_NAME}</Link>.
          </p>
        </>
      )}

      {STELLAR_LIVE && (
        <>
          <h3 id="stellar">On Stellar</h3>
          <p>
            Gloam runs its own vault there. {STELLAR_PRIVACY_NOTE} A payroll shows about how many people it paid. See{" "}
            <Link href="/docs/stellar#privacy">Stellar</Link>.
          </p>
        </>
      )}

      <h2 id="crowd">You hide in a crowd</h2>
      <p>
        A shared vault hides you among everyone else in it. The vaults are new, so the crowd is
        thin. If you are the only person with a note of your size, a cash out of that size is
        plainly yours. Treat it as weak until more people use it.
      </p>

      <h2 id="harder-to-link">Make a cash out harder to link</h2>
      <p>A cash out can be tied to you by its size, its timing and its address. You can change all three:</p>
      <ul>
        <li>
          <strong>A different amount.</strong> Don&apos;t cash out the exact sum that came in. The
          app warns you when the amount is within 1% of money you added or were paid in the last
          30 days, or when you added money in the last few hours.
        </li>
        <li>
          <strong>Later.</strong> Send it at a random time within an hour, 6 hours or a day. The
          relay holds only the proof, which fixes the amount and the address, and the fee is the
          one in force when it lands. You can cancel until it starts going out.
        </li>
        <li>
          <strong>In pieces.</strong> A stablecoin cash out above 5 can go as 2 to 4 pieces of
          ordinary sizes, each at its own random time. Pieces that land at one address can still
          be added up, so use a busy address or a different one for each.
        </li>
        <li>
          <strong>Another address.</strong> A fresh wallet that never deposited is best.
        </li>
      </ul>
      <p>
        <strong>A waiting proof shows roughly when it was made.</strong> So cash outs proven
        together can be grouped, and one proven right after a deposit points back at it. While
        the app is open it makes fresh proofs for waiting cash outs, last shortly before each one
        goes. Leaving it open until they go hides the most.
      </p>

      <h2 id="no-promises">What we will not promise</h2>
      <ul>
        <li>Invisibility from law, courts, or a subpoena</li>
        <li>Privacy once you cash out to a public address</li>
        <li>Safety if your device or browser is compromised</li>
        <li>Strong privacy while the vault has few users</li>
        <li>Recovery if you lose a note secret and have no backup</li>
      </ul>

      <h2 id="security">Your device and backups</h2>
      <ul>
        <li>
          <strong>Encrypted in your browser.</strong> Your notes and the key that opens payments to
          you are encrypted under a device key. Clearing site data removes them, so make a backup
          in <AppLink href="/app/settings">Settings</AppLink>.
        </li>
        <li>
          <strong>Passkey lock, optional.</strong> Face ID, Touch ID or a security key can wrap that
          device key, using a secret only the passkey can produce (WebAuthn PRF). There is no
          server or account behind it. If you lose the passkey, a backup is the only way back.
        </li>
        <li>
          <strong>Backups hold your balances.</strong> Restoring one needs only the backup, plus its
          passphrase if you set one, on any browser. It never needs the passkey.
        </li>
        <li>
          <strong>Each sign-in has its own private account.</strong> The accounts in one browser
          share its device key, so they are kept apart, not separately encrypted. Someone who can
          run code in that browser profile could open them. A passkey lock is offered only while
          the browser holds one account.
        </li>
      </ul>

      <h2 id="screening">Sanctions screening</h2>
      <p>
        Before a deposit, and before the relay sends a cash out, Gloam checks the public addresses
        involved: the wallet that deposits and the address that gets paid. Private payments,
        notes and amounts are never looked at.
      </p>
      <ul>
        <li>
          <strong>The OFAC list,</strong> from the{" "}
          <a href={SCREEN_LIST_INFO.source} target="_blank" rel="noreferrer">
            0xB10C copy
          </a>
          , ships with the app. This snapshot is from {SCREEN_LIST_INFO.snapshotDate} with{" "}
          {SCREEN_LIST_INFO.count} EVM addresses, so it can lag the official list.
        </li>
        <li>
          <strong>
            <a href={`https://etherscan.io/address/${CHAINALYSIS_ORACLE_ADDRESS}`} target="_blank" rel="noreferrer">
              Chainalysis&apos;s sanctions oracle
            </a>
          </strong>
          , a public contract on Ethereum. Our server reads it through an RPC node, which sees the
          address. Nothing is written on chain, and the request doesn&apos;t go to Chainalysis. If it
          can&apos;t be reached in {ORACLE_DEADLINE_MS / 1000} seconds, the OFAC list decides.
          {SOLANA_RINGS_ENABLED ? ` It covers EVM addresses only; a ${SOLANA_NAME} address is checked against OFAC's Solana entries.` : ""}
        </li>
        <li>
          An operator can also turn on Chainalysis&apos;s sanctions API. Chainalysis then receives
          the address.
        </li>
      </ul>
      <p>
        A blocked wallet sees &quot;This wallet can&apos;t use Gloam.&quot; Screening lives in the app
        and the relay. The vault contract is permissionless, so a transaction sent straight to it
        isn&apos;t screened.
      </p>

      <h2 id="issuers">Stablecoin issuers</h2>
      <p>
        An issuer can pause its coin or block the vault. Then no balance in that coin can be cashed
        out until it lifts the block, and nobody, the Gloam team included, can move it another way.
        The app reads the vault&apos;s standing and warns you if it is blocked.
      </p>
      <p>
        On Tempo, each stablecoin has a transfer policy (TIP-403) that the token checks on every
        transfer. For a deposit, your wallet must be allowed to send and the vault to receive. For a
        cash out, the vault must be allowed to send and the address to receive. Gloam checks both
        before you sign. Private payments move no tokens, so the policy never sees them. A private
        swap does move tokens, and reverts if any transfer is refused.
      </p>

      <h2 id="counting-people">How we count people</h2>
      <p>
        The app sends our server your connected address and which kinds of thing you did, a few
        minutes later and together, so it never lines up with a payment. The server turns the
        address into a one-way code with a secret key (HMAC-SHA256) and adds it to a counter that
        keeps no list (HyperLogLog). No address is stored, and no count is tied to a payment, an
        amount or a claim code.
      </p>
      <p>
        Two limits. Our server sees the address while it makes the code. And someone holding both
        the key and the counters could check whether a wallet they already know is probably in them,
        in all, for one kind of action, or on one day.
      </p>

      <h2 id="whats-new">What is new and what is not</h2>
      <p>
        <strong>Not new:</strong> the private pool design. Notes, nullifiers and a Merkle tree come
        from Zcash in 2016, and Tornado, Railgun and Cloak use the same pattern. Showing a private
        fact to someone you choose isn&apos;t new either.
      </p>
      <p>
        <strong>New, as far as our research found:</strong>
      </p>
      <ul>
        <li>
          The <Link href="/docs/proofs#payroll-total">payroll total proof</Link>: a run adds up to
          exactly a total, without showing who got what.
        </li>
        <li>
          Proofs made <Link href="/docs/proofs#made-for-one-person">for one reader</Link>, with the
          reader&apos;s name and an expiry bound into the proof. Viewing keys, the usual alternative,
          show your whole history and can&apos;t be taken back.
        </li>
        <li>
          Private payments for AI agents: a private method proposed for the Machine Payments Protocol (
          <a href="https://github.com/tempoxyz/mpp-specs/pull/376" target="_blank" rel="noreferrer">
            tempoxyz/mpp-specs#376
          </a>
          ), private x402 payments, and an <Link href="/docs/agents">MCP server</Link> with spending
          limits.
        </li>
      </ul>

      <p>
        Who can change the rules, what has been reviewed and the known gaps are on{" "}
        <Link href="/docs/threat-model">Security and trust</Link>. For other approaches to privacy,
        see <Link href="/docs/compare">how Gloam compares</Link>.
      </p>
    </DocsLayout>
  );
}
