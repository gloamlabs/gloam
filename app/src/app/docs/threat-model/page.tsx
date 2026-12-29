import type { Metadata } from "next";
import Link from "next/link";
import { DocsLayout } from "@/components/DocsLayout";
import { liveSwapMainnets, pqSwapsLiveAnywhere, swapPqLive, swapsPausedForMove } from "@/lib/vaultSwap";
import { ELYSIUM_ENABLED } from "@/lib/elysium";
import { BNB_ENABLED } from "@/lib/bnb";
import { ARC_ENABLED } from "@/lib/arc";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { FINAL_KEY_TESTNET_NAMES, MAINNET_PROOFS_SENTENCE, PQ_BORN_NAMES, PQ_MAINNET, PQ_TESTNET_NAMES, agree } from "@/lib/proofSystemCopy";
import { STELLAR_LIVE } from "@/lib/stellarLive";

/** New swaps go through a router bound to a post-quantum vault somewhere. */
const PQ_SWAPS = pqSwapsLiveAnywhere();
/** The mainnets whose swap router the Gloam Owner Safe owns. */
const SAFE_ROUTERS = ["Robinhood Chain", "Base", "Ethereum", ...(BNB_ENABLED && swapPqLive(56) ? ["BNB Chain"] : [])];
const and = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

export const metadata: Metadata = {
  title: "Security and trust",
  description:
    "Who can do what to a Gloam balance, what has been reviewed and what has not, who can change the rules, what we assume, and the gaps we know about.",
};

const ACTORS: { who: string; can: string; cannot: string }[] = [
  {
    who: "Anyone watching the chain",
    can: "See every deposit and cash out (wallet, asset, amount), who sent each transaction and when, and try to match deposits to exits by amount and timing.",
    cannot: "Tell which note a spend used, see the amount or parties of a private send, or see what anyone holds.",
  },
  {
    who: "The Gloam relay, run by the Gloam team",
    can: "See your IP address and the timing of what it sends for you, and refuse to send it.",
    cannot: "Change a cash out's recipient or amount, change what a swap delivers or where, learn a note secret, or move money.",
  },
  {
    who: "The Gloam team, as contract owner",
    can: "Raise deposit limits, add assets or raise the fee after a public 3-day wait, lower limits or close deposits at once, and change the web app you load.",
    cannot: "Move pooled funds, stop a cash out, or replace a mainnet vault's proof checkers.",
  },
  {
    who: "Someone who pays you",
    can: "Spend the payment back until you secure it, since they made its secret. The app secures it while it is open.",
    cannot: "Take it back once you have secured it.",
  },
  {
    who: "Anyone holding a claim link",
    can: "Claim it. A plain link is like cash. A link locked with a phrase is only as strong as the phrase, because it can be guessed offline (PBKDF2, 120,000 rounds).",
    cannot: "Claim a payment sealed to a Gloam address.",
  },
  {
    who: "A stablecoin issuer",
    can: "Pause its coin or block the vault, so no balance in that coin can be cashed out until it lifts the block. Some token standards also let an issuer burn a blocked holder's balance.",
    cannot: "See inside the vault, or tell whose money is in it.",
  },
  {
    who: "RPC providers",
    can: "See your IP address read the vault's public logs, as every visitor's app does, and the transactions you send or wait on.",
    cannot: "Learn which notes are yours. Your browser checks your notes against those logs itself.",
  },
  {
    who: "Anyone posting to the payment board",
    can: "Post any message (up to 8 KB) from their own wallet, for the price of gas. The board has no owner and keeps every message, so junk makes your scan read more.",
    cannot: "Fake a payment. The app counts a message only when it opens a note that is in the vault and unspent.",
  },
  {
    who: "Someone with your device or browser",
    can: "Use an unlocked session, or read your notes if they control the browser while it is open.",
    cannot: "Read your notes from storage alone. They are encrypted (AES-GCM) under a key the browser will not export, or under your passkey.",
  },
  {
    who: "Gloam's recovery store",
    can: "See a backup's id, a hash of its write token, its size and when it changes.",
    cannot: "Open it. The key comes from your wallet signature or passkey and never reaches the server.",
  },
];

export default function DocsThreatModelPage() {
  return (
    <DocsLayout
      title="Security and trust"
      lede="Who can do what to a Gloam balance, what has been reviewed, who can change the rules, and the gaps we know about. For anyone deciding whether to trust it, and for security researchers."
      glance={[
        { label: "Outside review", value: "The original vault contracts" },
        { label: "Admin withdraw", value: "None" },
        { label: "Rule changes", value: "Public 3-day wait" },
        { label: "Report to", value: "hello@gloam.trade" },
      ]}
    >
      <h2 id="reviews">What has been reviewed</h2>
      <ul>
        <li>
          <strong>Reviewed by an outside firm:</strong> the original vault contracts, by Kann
          Audits (<Link href="/security">report, 1 November 2026</Link>). No Critical, High or
          Medium issues.
          {PQ_MAINNET
            ? " The post-quantum vaults run the same vault code with new verifiers, so none of the findings is fixed in them. Some no longer apply because an owner guard holds each vault. The security page gives each one's status."
            : " Its findings are acknowledged and not fixed; changes land in the next vault."}
        </li>
        <li>
          <strong>Internal review or testing only:</strong>{" "}
          {PQ_MAINNET ? "the post-quantum verifiers, the move routers, GloamProofStage, " : ""}
          the owner guard, the swap routers, the circuits, the app, the SDK, the MCP server and
          the relay{STELLAR_LIVE ? ", and everything on Stellar" : ""}.
          {PQ_MAINNET &&
            " The post-quantum parts were tested on forks of the live vaults with real proofs. No outside firm has reviewed them yet."}
        </li>
      </ul>
      <p>
        The internal review before mainnet closed on 20 October 2026 with no Critical or High
        findings open.
      </p>

      <h2 id="actors">Who can do what</h2>
      <div className="overflow-x-auto">
        <table className="min-w-[760px] [&_th]:whitespace-normal">
          <thead>
            <tr>
              <th>Who</th>
              <th>Can</th>
              <th>Cannot</th>
            </tr>
          </thead>
          <tbody>
            {ACTORS.map((a) => (
              <tr key={a.who}>
                <td>
                  <strong>{a.who}</strong>
                </td>
                <td>{a.can}</td>
                <td>{a.cannot}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        What an explorer shows on each network is on{" "}
        <Link href="/docs/privacy-model">What stays private</Link>.
      </p>

      <h2 id="owner">Who can change the rules</h2>
      <p>
        A small contract with no upgrade path, the VaultOwnerGuard, owns each mainnet vault. It
        can pass on deposit limit changes, fee changes{ARC_ENABLED ? " and, except on Arc," : " and"} the sweep of coin sent
        by mistake, and nothing else. So a mainnet vault&apos;s proof checkers can never be
        replaced, and its ownership can never move again. The Gloam Owner Safe runs the guards
        and needs 2 of 3 signatures
        {ELYSIUM_ENABLED ? " (on Elysium, the owner wallet runs it until Safe is deployed there)" : ""}.
      </p>
      <ul>
        <li>
          <strong>After a public 3-day wait:</strong> raise a deposit limit, add an asset, or
          raise the fee.
        </li>
        <li>
          <strong>At once:</strong> lower a deposit limit, down to zero. That stops new
          deposits, never cash outs or private payments.
        </li>
        <li>
          <strong>Never:</strong> take pooled funds. No function does it. Notes leave only
          through a proof.
        </li>
      </ul>
      <p>
        <strong>What that costs.</strong> A bug in a proof checker can&apos;t be patched in
        place. We would close deposits, waive the cash-out fee and move people to a new vault.
        If the bug let someone forge a proof, nothing on chain could stop them taking money
        before everyone left. If it made the checker refuse valid proofs, it could never be
        repaired.
      </p>
      <p>
        Read <code>owner()</code> on a vault to check, or use{" "}
        <Link href="/verify#contracts">/verify</Link>. A testnet vault can still be held by the
        owner wallet directly, and there a proof checker can be replaced after 3 days&apos;
        notice.
      </p>

      <h2 id="fees">Limits and fees</h2>
      <ul>
        <li>
          <strong>Deposit limits</strong> cap what each vault takes while it is young. Cash outs
          and private payments are never limited. Live limits are on{" "}
          <Link href="/compliance#assets">Compliance</Link>.
        </li>
        <li>
          <strong>Fees.</strong> Direct deposits and private payments are free. A cash out costs{" "}
          {CASH_OUT_FEE_PERCENT}, paid to a separate treasury wallet. Money bridged in pays the
          bridge&apos;s fees.
        </li>
        <li>
          Gloam currently puts half of its protocol fees toward $GLOAM buybacks, a treasury
          decision that can change. Half of what is bought is burned and half goes to the
          treasury.
        </li>
      </ul>

      <h2 id="proof-systems">Proof systems and keys</h2>
      {PQ_MAINNET ? (
        <>
          <p>
            {MAINNET_PROOFS_SENTENCE} They need no trusted setup. We moved because the Ethereum
            Foundation said on 6 December 2026 that BN254, the curve under the older Groth16
            proofs, should be treated as insecure. A note made before the move stays in its old
            vault until its owner moves it, and only its owner can.
            {PQ_BORN_NAMES ? ` ${PQ_BORN_NAMES} had no old vault.` : ""}
          </p>
          <p>
            The old vaults and the <Link href="/docs/proofs">proofs you share</Link> still use
            Groth16, with the final keys from the ceremony below.
          </p>
        </>
      ) : (
        <p>Mainnet proofs are Groth16, with the final keys from the ceremony below.</p>
      )}
      <p id="ceremony">
        <strong>The ceremony</strong> finished on 17 October 2026: the public Hermez Powers of
        Tau (54 contributors), then 13 contributions to the six circuits, sealed with drand round
        6561386. The keys are safe if one of the 13 destroyed their secret. The{" "}
        <a href="https://github.com/gloamlabs/gloam/releases/tag/ceremony-final">transcript</a> is
        public, the verifiers are in <code>contracts/src/verifiers/final</code>, and the app checks
        each circuit file against a fixed SHA-256 fingerprint.
      </p>
      <p>
        <strong>Testnets.</strong> The Robinhood Chain and Tempo testnets use development keys
        from one contributor, who could forge proofs there. They are for practice only.
        {PQ_MAINNET ? (
          <>
            {PQ_TESTNET_NAMES ? ` ${PQ_TESTNET_NAMES} ${agree(PQ_TESTNET_NAMES, "checks", "check")} post-quantum proofs like mainnet.` : ""}
            {FINAL_KEY_TESTNET_NAMES ? ` ${FINAL_KEY_TESTNET_NAMES} ${agree(FINAL_KEY_TESTNET_NAMES, "runs", "run")} the final keys.` : ""}
          </>
        ) : (
          " Base Sepolia and Ethereum Sepolia run the final keys."
        )}
      </p>

      <h2 id="swaps">Private swaps</h2>
      <p>
        A swap hides who swapped, not the tokens or the amounts. How it works is on{" "}
        <Link href="/docs/private-swaps">Private swaps</Link>. What you trust:
      </p>
      <ul>
        <li>
          <strong>The router.</strong> It can&apos;t be upgraded, and no owner function moves
          money. It trades only on Uniswap v4 pools on its list, or on Tempo&apos;s stablecoin
          exchange. Adding a pool takes 3 days of public notice; removing one is immediate.
          {PQ_SWAPS
            ? ` The Gloam Owner Safe owns it on ${and(SAFE_ROUTERS)}${ELYSIUM_ENABLED ? ", the owner wallet on Elysium" : ""}, and nobody owns it on Tempo.`
            : ""}
          {swapsPausedForMove() ? " Swaps are paused while balances move to the post-quantum vaults." : ""}
        </li>
        <li>
          <strong>The venues are outside code.</strong> The router checks that it got the full
          output and paid no more than arrived. The worst a pool or its hook can do is make a
          swap fail or keep its price buffer.
        </li>
        <li>
          <strong>Price moves.</strong> A trader who moves the price before a swap lands can take
          up to the buffer, which would otherwise go to the treasury. Past that, the swap
          reverts. On Ethereum, searchers can see a swap before it lands.
        </li>
        <li>
          <strong>A swap made to fail.</strong> A sent swap&apos;s first step can be copied and
          sent alone. The money then waits at an escrow only the router can open, and only back
          to its owner, less the refund cost. The attacker gains nothing.
        </li>
        <li>
          <strong>A reverted swap can still land</strong> until its deadline, or until the
          app moves its note, and only exactly as it was made. The app moves the note about a
          minute after a failed swap, or an hour after one it never heard back about.
        </li>
        <li>
          <strong>A full vault can hold a refund.</strong> A refund is a deposit, so a lowered
          limit can make it wait. {PQ_SWAPS ? "You can then wait, which keeps it private, or exit to a wallet, which is public." : "It waits until there is room."}
        </li>
        <li>
          <strong>Price checks are in the app, not the router.</strong> The router only holds a
          swap to the amount you agreed to.
        </li>
      </ul>
      {PQ_SWAPS && (
        <p>
          New swaps on {liveSwapMainnets()} go through routers bound to the post-quantum vaults,
          reviewed internally twice on 10 December 2026. The relay sends each one in parts through
          GloamProofStage, which holds no funds. Earlier routers stay only for refunds.
        </p>
      )}

      <h2 id="web-app">The web app, links and agents</h2>
      <ul>
        <li>
          <strong>The web app.</strong> The code you load from gloam.trade makes and stores your
          notes, so a malicious or compromised build could read them. The code is open source,
          and you can run the SDK yourself instead.
        </li>
        <li>
          <strong>Links.</strong> A claim link&apos;s secret sits after the <code>#</code>, which
          browsers don&apos;t send to servers. Our analytics drop everything after{" "}
          <code>?</code> and <code>#</code>.
        </li>
        <li>
          <strong>Agents.</strong> The MCP server you run keeps note secrets encrypted on that
          machine and enforces the spending limits itself, so a compromised machine can ignore
          them. The hosted Gloam tools hold no secrets.
        </li>
      </ul>

      <h2 id="assumptions">What we assume</h2>
      <ul>
        {PQ_MAINNET ? (
          <>
            <li>
              The post-quantum proof system (Spartan sumchecks and a hiding Reed-Solomon
              commitment, hashed with Keccak, over the BN254 scalar field) and the Poseidon hash
              are sound, and our circuits enforce what we say they do.
            </li>
            <li>
              For notes still in the old vaults, and for shareable proofs: Groth16 on BN254 is
              sound, and at least one ceremony contributor destroyed their secret.
            </li>
          </>
        ) : (
          <>
            <li>Groth16 and the Poseidon hash are sound, and our circuits enforce what we say they do.</li>
            <li>At least one ceremony contributor destroyed their secret.</li>
          </>
        )}
        <li>The networks and the stablecoin contracts behave as documented.</li>
        <li>The browser&apos;s built-in cryptography is correct, and your device is not compromised.</li>
      </ul>

      <h2 id="gaps">Known gaps</h2>
      <ul>
        <li>
          <strong>Few people to hide among.</strong> The vaults are new. If you deposit 137 and
          someone cashes out 137 an hour later, an observer will guess it was you, and no proof
          can stop that. See{" "}
          <Link href="/docs/privacy-model#harder-to-link">how to make a cash out harder to link</Link>.
        </li>
        <li>
          <strong>No outside review beyond the original vaults.</strong> See{" "}
          <a href="#reviews">above</a>.
        </li>
        <li>
          <strong>The team runs the relay.</strong> It can go down or refuse. You can then send
          from your own wallet, which shows your wallet as the sender. Swaps wait, because they
          only go through the relay.
        </li>
        <li>
          <strong>Public RPCs see your IP address</strong> wait on the transactions you send,
          which can tie it to a deposit or a payment.
        </li>
        <li>
          <strong>Local keys are tied to the device.</strong> Notes are encrypted at rest under
          a device key, or that key wrapped by a passkey. A key from your wallet or a passphrase
          is still open work.
        </li>
      </ul>

      <h2 id="out-of-scope">Out of scope</h2>
      <ul>
        <li>Linking you through information you share yourself, or cashing out to an address tied to your name.</li>
        <li>Social engineering, phishing for your recovery signature, or a compromised device.</li>
        <li>Attacks that only slow down public RPCs or the chain itself.</li>
      </ul>

      <h2 id="report">Report a problem</h2>
      <p>
        Email <a href="mailto:hello@gloam.trade">hello@gloam.trade</a> with &quot;Security&quot;
        in the subject: the contract, route or page, exact steps or a proof of concept, and the
        impact. Test on a fork or a local chain, not on the live service or other people&apos;s
        notes.
      </p>
      <p>
        There is no paid bug bounty yet. We reply within three days, credit you by name once a
        fix ships, and you are free to publish after that. The full policy is in the
        repository&apos;s{" "}
        <a href="https://github.com/gloamlabs/gloam/blob/main/SECURITY.md">SECURITY.md</a>.
      </p>
    </DocsLayout>
  );
}
