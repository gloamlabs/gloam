import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "next/link";
import { DocsLayout } from "@/components/DocsLayout";
import { ELYSIUM } from "@/lib/elysium";
import { BNB } from "@/lib/bnb";
import { CASH_OUT_FEE_BPS, CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";

export const metadata: Metadata = {
  title: "API reference",
  description:
    "The @gloamtrade/sdk functions by job: networks, deposits, payments, cash outs, swaps, proofs, receiving, x402 and receipts. One import.",
};

/** A two-column table: an export, and what it gives you. */
function Exports({ rows }: { rows: [ReactNode, ReactNode][] }) {
  return (
    <div className="overflow-x-auto">
      <table>
        <thead>
          <tr>
            <th>Export</th>
            <th>What it does</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, does], i) => (
            <tr key={i}>
              <td>{name}</td>
              <td>{does}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function DocsSdkReferencePage() {
  return (
    <DocsLayout
      title="API reference"
      lede="The functions of @gloamtrade/sdk, grouped by job. For developers who already know the SDK guide. Everything comes from one import."
      quickLinks={[
        { href: "/docs/quickstart", label: "Quickstart" },
        { href: "/docs/sdk", label: "SDK guide" },
        { href: "https://github.com/gloamlabs/gloam/blob/main/packages/sdk/README.md", label: "SDK README" },
        { href: "https://github.com/gloamlabs/gloam/blob/main/packages/sdk/CHANGELOG.md", label: "Changelog" },
      ]}
    >
      {/* ─────────────────────────  networks  ───────────────────────── */}
      <h2 id="networks">Networks</h2>
      <p>
        A <code>GloamNetwork</code> carries <code>key</code>, <code>label</code>, <code>chainId</code>, <code>pool</code>
        , <code>deployBlock</code>, <code>testnet</code>, <code>ceremony</code>, <code>rpcUrl</code>,{" "}
        <code>explorerUrl</code>, <code>chain</code> (a viem <code>Chain</code>) and <code>assets</code>.
      </p>
      <Exports
        rows={[
          [
            <code key="n">mainnetNetwork(chain)</code>,
            <>
              A mainnet, or <code>null</code> if this version has no vault for it: <code>&quot;robinhood&quot;</code>,{" "}
              <code>&quot;tempo&quot;</code>, <code>&quot;base&quot;</code>, <code>&quot;ethereum&quot;</code>
              {ELYSIUM ? <>, <code>&quot;elysium&quot;</code></> : null}
              {BNB ? <>, <code>&quot;bnb&quot;</code></> : null}. Its <code>pool</code> is the old vault where there is
              one, so wrap it in <code>pqNetwork</code>
            </>,
          ],
          [
            <code key="n">pqNetwork(net)</code>,
            <>
              The network pointed at its post-quantum vault. Adds <code>proofSystem</code>, <code>legacyPool</code> and{" "}
              <code>moveRouter</code>. A network with no such vault comes back on Groth16
            </>,
          ],
          [<code key="n">testnetNetwork(chain)</code>, <>A chain&apos;s testnet, with the same names, or <code>null</code></>],
          [
            <code key="n">gloamNetworks()</code>,
            <>
              Every network, mainnets first. <code>getGloamNetwork(key)</code> gives one, such as{" "}
              <code>&quot;base-mainnet&quot;</code>, or <code>&quot;base&quot;</code> for Base Sepolia
            </>,
          ],
          [
            <code key="n">gloamReadTransport(net)</code>,
            "A viem transport that sends old reads to an RPC that keeps them, and refuses an empty log answer the chain does not back",
          ],
          [
            <code key="n">proofSystemOf(chainId, pool)</code>,
            <>
              <code>&quot;pq&quot;</code> or <code>&quot;groth16&quot;</code>, for a vault by its address
            </>,
          ],
          [
            <code key="n">ceremonyForChainId(chainId)</code>,
            <>
              Which Groth16 keys a chain uses: <code>&quot;production&quot;</code> on mainnet, Base Sepolia and Ethereum
              Sepolia, <code>&quot;dev&quot;</code> on the Robinhood Chain and Tempo testnets
            </>,
          ],
          [
            <code key="n">circuitArtifactUrls(circuit, chainId)</code>,
            <>
              The Groth16 <code>{"{ wasm, zkey }"}</code> URLs for that chain. A post-quantum vault uses{" "}
              <code>PQ_ARTIFACTS</code> instead
            </>,
          ],
        ]}
      />

      <h3 id="limits-and-fees">Limits, fees and approvals</h3>
      <Exports
        rows={[
          [
            <code key="n">readDepositLimit(client, pool, asset)</code>,
            <>
              The live limit: <code>{"{ on, perDeposit, total, deposited, room, unlimited }"}</code>
            </>,
          ],
          [
            <code key="n">cashOutFee(amount, bps?)</code>,
            <>
              What the vault keeps. The default is <code>CASH_OUT_FEE_BPS</code>, {CASH_OUT_FEE_BPS} ({CASH_OUT_FEE_PERCENT})
            </>,
          ],
          [
            <code key="n">readCashOutFeeBps(client, pool)</code>,
            <>
              The rate a vault charges now. Base Sepolia and Ethereum Sepolia are still at <code>25</code>
            </>,
          ],
          [
            <code key="n">approvalSteps(chainId, token, allowance, amount)</code>,
            <>
              The <code>approve</code> values a deposit needs, in order. For USDT on Ethereum that can be{" "}
              <code>[0, amount]</code>
            </>,
          ],
          [
            <code key="n">cashOutTargetProblem(to, net)</code>,
            <>
              Why a cash out to that address would be lost, or <code>null</code>. <code>buildUnshieldIntent</code> checks
              it for you
            </>,
          ],
        ]}
      />

      <h3 id="assets">Asset addresses</h3>
      <ul>
        <li>
          <strong>Robinhood Chain:</strong> <code>RH_MAINNET_USDG</code>, <code>GLOAM_TOKEN</code>. No new deposits:{" "}
          <code>RH_MAINNET_PONS</code>, <code>RH_MAINNET_CASHCAT</code>, <code>RH_MAINNET_AI</code>,{" "}
          <code>RH_MAINNET_ORBIO</code>
        </li>
        <li>
          <strong>Tempo:</strong> <code>TEMPO_USDCE</code>, <code>TEMPO_PATHUSD</code>, <code>TEMPO_USDT0</code>,{" "}
          <code>TEMPO_OUSD</code>
        </li>
        <li>
          <strong>Base:</strong> <code>BASE_USDC</code>, <code>BASE_EURC</code>, <code>BASE_USDT</code>; on Sepolia{" "}
          <code>BASE_SEPOLIA_USDC</code>, <code>BASE_SEPOLIA_EURC</code>
        </li>
        <li>
          <strong>Ethereum:</strong> <code>ETHEREUM_USDC</code>, <code>ETHEREUM_USDT</code>, <code>ETHEREUM_USDG</code>,{" "}
          <code>ETHEREUM_PYUSD</code>, <code>ETHEREUM_EURC</code>; on Sepolia the same with{" "}
          <code>ETHEREUM_SEPOLIA_</code>, without USDT
        </li>
        <li>
          <strong>Any chain&apos;s own coin:</strong> <code>NATIVE_ASSET</code>, the zero address. Not on Tempo.
        </li>
        <li>
          <strong>Robinhood Chain testnet:</strong> <code>RH_USDG</code>
        </li>
      </ul>
      <p>
        Every address is also in <code>net.assets</code> and on <Link href="/docs/chain#assets">Networks</Link>.
      </p>

      {/* ─────────────────────────  builders  ───────────────────────── */}
      <h2 id="builders">Intent builders</h2>
      <p>Each builder makes the proof and returns an unsigned intent. You send it.</p>
      <Exports
        rows={[
          [<code key="n">buildShieldBoundIntent</code>, <>Deposit. Makes a note and calls <code>shieldBound(...)</code></>],
          [
            <code key="n">buildPrivateSendIntent</code>,
            <>
              Private payment. Calls <code>transfer(...)</code> and returns the payment and change notes
            </>,
          ],
          [<code key="n">buildUnshieldIntent</code>, <>Cash out. Calls <code>unshield(...)</code></>],
          [
            <code key="n">buildSwapIntent</code>,
            <>
              Private swap through the swap router. <code>quoteSwap</code> prices it, <code>sendSwap</code> sends it, and{" "}
              <code>buildSwapRefund</code> and <code>buildSwapExit</code> get the money back if it stops
            </>,
          ],
          [
            <code key="n">buildVaultMove</code>,
            <>
              Moves a note from an old vault to the new one, in one call. Needs a Groth16 unshield proof (
              <code>proveUnshield</code>) and a post-quantum shield proof (<code>proveShield</code>)
            </>,
          ],
        ]}
      />
      <pre>
        <code>{`interface ShieldBoundIntentParams {
  amountWei: bigint;          // base units
  asset?: Address;            // default NATIVE_ASSET
  chainId?: number;           // default Robinhood Chain testnet; pass yours
  poolAddress?: Address;      // default the chain's old vault; pass net.pool
  prove: Prover;              // for the shield circuit (\`prover\` works too)
  agentAddress?: Address | null;
}
interface UnshieldIntentParams {
  secretHex: \`0x\${string}\`;  // the note's secret
  amountWei: bigint;          // the whole note
  to: Address;                // public recipient
  path: PoseidonMerklePath;   // from syncTree
  prove: Prover;
  asset?: Address; poolAddress?: Address; chainId?: number; agentAddress?: Address | null;
}
interface PrivateSendIntentParams {
  secretHex: \`0x\${string}\`;
  amountInWei: bigint;        // the note you spend
  amountPayWei: bigint;       // what you send; the rest is your change note
  path: PoseidonMerklePath;
  prove: Prover;
  paySeed?: \`0x\${string}\`;   // randomNoteSeed().seed: the payment fits a short claim link
  asset?: Address; poolAddress?: Address; chainId?: number; agentAddress?: Address | null;
}

interface GloamIntent<K> {
  intent: K;
  chainId: number;
  agentAddress: Address | null;
  plan: PlanFor<K>;           // what will happen, no secrets
  privacy: string;            // what is and isn't hidden, in words
  execution: string;          // how to send it, in words
  exec: { poolAddress: Address; fn: PoolFn; valueWei: bigint; args: readonly unknown[] };
}`}</code>
      </pre>

      <h3 id="sending">Sending</h3>
      <Exports
        rows={[
          [
            <code key="n">relayIntent(intent)</code>,
            "Sends a private payment or a cash out through Gloam's relay, which pays the gas. Returns the hash. The relay can't change it",
          ],
          [<code key="n">relayMemo(args)</code>, "Posts the sealed message that lets a payee find a payment"],
          [<code key="n">relayVaultMove(chainId, call)</code>, "Sends a note's move to the new vault"],
          [
            <code key="n">stagePlan(chainId, pool, data)</code>,
            <>
              For your own wallet: the parts to write first (<code>writeStagedParts</code>) and the call to send last, or{" "}
              <code>null</code> when it fits in one transaction. Never approve <code>GloamProofStage</code> or send it
              funds
            </>,
          ],
        ]}
      />

      {/* ─────────────────────────  prover  ───────────────────────── */}
      <h2 id="prover">Provers</h2>
      <pre>
        <code>{`type Prover = (input: Record<string, string | string[]>) => Promise<ProveResult>
type ProveResult = { proofBytes: Hex; publicSignals?: string[] }

// post-quantum vaults
pqWasmBackend(proverWasm: Uint8Array | ArrayBuffer): Promise<PqWasmBackend>
pqProver({ backend, circuit, load }): PqProve
  // circuit: "shield" | "transfer" | "unshield"
  // load: () => Promise<{ blob: Uint8Array; wasm: Uint8Array }>  (.pqc blob + witness generator)
PQ_ARTIFACTS          // the files and their SHA-256
PQ_PROOF_MAX_BYTES    // 256 KB: a larger proof is refused

// Groth16 vaults: paths in node, URLs in the browser
artifactProver({ wasm, zkey }): Prover
proveGroth16(input, wasm, zkey): Promise<{ proofBytes: Hex; publicSignals: string[]; proof: Groth16Proof }>`}</code>
      </pre>
      <p>
        The <Link href="/docs/quickstart">quickstart</Link> has the code that fetches and checks the files. A deposit proof
        is about 61 KB, a payment or cash-out proof about 152 KB.
      </p>
      <p>
        <code>PUBLIC_INPUTS</code> pins the order the verifiers expect: shield{" "}
        <code>[commitment, amount, asset]</code>, unshield <code>[root, nullifier, asset, amount, to]</code>, transfer{" "}
        <code>[root, nullifier, newCommitment0, newCommitment1]</code>.
      </p>

      {/* ─────────────────────────  notes and tree  ───────────────────────── */}
      <h2 id="notes">Notes and the tree</h2>
      <pre>
        <code>{`makeBoundNotePoseidon(amount: bigint, asset?: Address): Promise<BoundNote>
openNotePoseidon(secretHex: Hex, amount: bigint, asset: Address): Promise<{ commitment: Hex; nullifier: Hex }>
interface BoundNote {
  secret: Hex; commitment: Hex; nullifier: Hex;
  secretField: bigint; commitmentField: bigint; nullifierField: bigint;
}

// rebuild the vault's tree from chain logs
syncTree(client: PublicClient, { pool, fromBlock?, chunkSize? }): Promise<SyncedTree>
interface SyncedTree {
  tree: IncrementalMerkleTreePoseidon;
  leaves: ChainLeaf[];
  root: Hex; leafCount: number;
  indexByCommitment: Map<string, number>;
  pathForLeaf(i: number): Promise<PoseidonMerklePath | null>;
  pathForCommitment(c: Hex): Promise<PoseidonMerklePath | null>;  // hand this to a builder
}
assertTreeMatchesChain(client, pool, synced): Promise<boolean>`}</code>
      </pre>
      <p>
        <strong>Spending more than once?</strong> Keep a <code>createTreeSync</code> instead. It reads only the new
        blocks each time, and <code>gloamLeafSeed(network)</code> gives it a fast start. It checks every root against the
        vault.
      </p>

      {/* ─────────────────────────  receiving  ───────────────────────── */}
      <h2 id="receiving">Addresses and receiving</h2>
      <pre>
        <code>{`generateReceiveKey(opts?): Promise<ReceiveKey>   // { tag: "gloamr2.…", privateJwk, mlkemSeed }
upgradeReceiveKey(key): ReceiveKey               // add the ML-KEM half to a gloamr1 key
classicReceiveTag(tag): string | null            // the gloamr1 form of the same key
isOwnReceiveTag(payTo, key): boolean             // the key's address, in any of its forms
isReceiveTag(s) / isPostQuantumReceiveTag(s) / assertReceiveTag(s)
isPayableReceiveTag(s) / isShortReceiveTag(s)    // a whole address, or a well-formed short one

// short addresses, gloamr3.…
shortReceiveTag(tag): string | null              // no read needed
shortReceiveTagStageCall(tag)                    // the call that writes it on Base
shortReceiveTagWritten(short, opts?): Promise<boolean>
resolveReceiveTag(input, opts?): Promise<string> // the whole address, read from Base and checked
//   throws ShortAddressError: "not_found" | "bad_keys" | "unreachable"

buildPaymentRequestLink({ payTo, network, asset, amount?, note?, name? }): string
scanIncomingPayments({ client, network, receiveKey, fromBlock?, toBlock? }): Promise<{ payments, scannedTo }>
openIncomingPayment({ client, network, receiveKey, sealedTicket })   // a code handed over
sweepReceivedNote(p): Promise<SweepResult>       // move it to a note only you know; credit on final: true`}</code>
      </pre>
      <p>
        Worked through in <Link href="/docs/sdk#receive">take payments and read their notes</Link>.
      </p>

      {/* ─────────────────────────  x402  ───────────────────────── */}
      <h2 id="x402">x402 payments</h2>
      <p>
        The seller prices a resource, the agent pays it privately and presents the payment, and the seller sweeps it
        before serving. Worked example: <code>examples/pay-x402</code>.
      </p>
      <pre>
        <code>{`// seller: the 402 challenge (payTo must be a Gloam address)
buildGloamPaymentRequirements(p): GloamPaymentRequirements

// agent: build the payment (does not send it)
buildGloamPayment(p): Promise<BuiltPayment>
//   p: { requirements, senderSecretHex, senderNoteAmountWei, path, prove,
//        issuerTag?, disclosureProver?, resolve?, issuedAt? }
// agent: send payment.intent (relayIntent), then make the header once it confirms
gloamPaymentHeader(payment, txHash): Promise<string>
stampGloamPaymentHeader(header, secret): Promise<string>     // present an old header again

// seller: open, check and sweep; serve only when grantAccess is true
settleGloamPayment(p): Promise<SettleResult>
//   p: { requirements, payload, receiveKey, prove, chain, submit, beforeSubmit?, now?, clockSkewSeconds? }
//   SettleResult: { grantAccess, final, status, freshNote, reason }

// lower level
openGloamPaymentNote(paymentNote, receiveKey)
verifyGloamPayment({ requirements, payload, note }): VerifyResult   // always final: false
checkGloamPaymentBinding({ requirements, payload, note, now? })
buildComplianceDisclosure(p): Promise<GloamComplianceDisclosure>    // optional, for one issuer
encodeRequirements / decodeRequirements, encodePaymentHeader / decodePaymentHeader`}</code>
      </pre>
      <ul>
        <li>
          <strong>A payment is good for one resource, at one price.</strong> The seller refuses it for another, or when it
          is presented more than <code>maxTimeoutSeconds</code> (plus 60 seconds) after its stamp.
        </li>
        <li>
          <strong>It is final only once swept.</strong> The payer made the note, so it could spend it back until then. If
          it does, the sweep fails and access is refused.
        </li>
        <li>
          <strong>The note is sealed to the seller,</strong> so nobody who sees the header can open it.
        </li>
      </ul>
      <p>
        For a public payee, see <Link href="/docs/integrate#gloam-cashout">gloam-cashout</Link>.
      </p>

      {/* ─────────────────────────  commerce  ───────────────────────── */}
      <h2 id="commerce">Payment receipts</h2>
      <p>
        Prove a private payment and put it in a merkle root as one <code>bytes32</code>. The guide is in{" "}
        <Link href="/docs/integrate#commitments">Agent kits and x402</Link>.
      </p>
      <pre>
        <code>{`buildPrivatePaymentWithReceipt(p): Promise<PrivatePaymentWithReceipt>
//   p: { payTo, chainId, poolAddress?, asset, amountWei, from: { secretHex, amountWei, path },
//        prove, note?, receipt: { verifier, expiresAt?, reveal?, minAmountWei? } }
//   returns { intent, paymentNote, changeNote, sealedTicket, memo, receiptPlan }
buildPaymentReceipt({ plan, path, txHash, prove }): Promise<PaymentReceiptRecord>

paymentReceiptLeaf({ chainId, pool, txHash, publicSignals }): Hex
verifyPaymentReceiptLeaf(leaf, fields): boolean
checkPaymentReceipt(record, { leaf?, verifySnark?, client?, now?, allowTestnet? }): Promise<ReceiptCheckResult>
verifyGroth16(vkey, publicSignals, proof): Promise<boolean>
paymentProofText(record): string            // gloampay1:… for /verify and the partner API

agentSigningAllowlist({ chainId?, assets? }): AgentSigningEntry[]   // every call an agent signs`}</code>
      </pre>

      {/* ─────────────────────────  proof text  ───────────────────────── */}
      <h2 id="proof-text">Proof text</h2>
      <p>
        A proof travels as text: a prefix, then base64 JSON. From 0.18.0 the SDK has the functions the app uses, so a
        token made here opens at <Link href="/verify">/verify</Link>.
      </p>
      <pre>
        <code>{`encodeProof(proof: AnyProof): string
decodeProof(text: string): AnyProof    // throws if it isn't one, or is damaged
isGloamProof(text: string): boolean

FUNDS_PROOF_PREFIX      // "gloamfunds1:"
PAYMENT_PROOF_PREFIX    // "gloampay1:"
PAYROLL_PROOF_PREFIX    // "gloamroll1:"
BALANCE_PROOF_PREFIX    // "gloambal1:"
PAYROLL_MAX_PAYMENTS_TOTAL, PAYROLL_MAX_PARTS   // 256 payments, in up to 8 parts

type AnyProof = FundsProof | PaymentProof | PayrollProof | BalanceProof`}</code>
      </pre>
      <p>
        <code>decodeProof</code> checks the shape, not whether the proof holds. To check one, open it at{" "}
        <Link href="/verify">/verify</Link> or call <code>GloamApiClient.verifyProof</code>. What each one shows is on{" "}
        <Link href="/docs/proofs">Proofs</Link>.
      </p>

      <h2 id="retired">Still exported, no longer used</h2>
      <p>
        The old sealed trade is retired, and its functions stay only for older code: <code>buildPrivateTradeIntent</code>,{" "}
        <code>buildSealedSwapWitness</code>, the sealed-rate math and <code>publicAmountOutMin</code>. So does{" "}
        <code>buildShieldIntent</code>, which no mainnet vault accepts. <code>SEALED_VAULT</code> is the Robinhood Chain
        testnet vault, the default when you name no chain.
      </p>
    </DocsLayout>
  );
}
