import type { Metadata } from "next";
import Link from "next/link";
import { DocsLayout } from "@/components/DocsLayout";
import { CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { ELYSIUM } from "@/lib/elysium";

export const metadata: Metadata = {
  title: "Quickstart",
  description:
    "Make your first private balance with @gloamtrade/sdk in about ten minutes: install, prove, deposit, cash out. On mainnet, or on testnet.",
};

export default function DocsQuickstartPage() {
  return (
    <DocsLayout
      title="Quickstart"
      lede="Go from an empty project to a private balance and back out in about ten minutes. For developers. Every step runs as written, with real proofs checked on chain."
      quickLinks={[
        { href: "/docs/sdk", label: "SDK guide" },
        { href: "/docs/sdk/reference", label: "API reference" },
        { href: "/docs/chain", label: "Networks" },
        { href: "/docs/testnet", label: "Practice on testnet" },
      ]}
    >
      <h2>The short way</h2>
      <p>One command gives you a working app that deposits from the browser, on localhost:3000:</p>
      <pre>
        <code>{`npm create gloam-app@latest my-private-app
cd my-private-app && npm install && npm run dev`}</code>
      </pre>
      <p>The rest of this page builds the same thing by hand.</p>

      <h2>What you need</h2>
      <ul>
        <li>Node 18 or later, or a browser app with a bundler. The SDK ships TypeScript source.</li>
        <li>
          <strong>On mainnet:</strong> a wallet on Robinhood Chain with some USDG, and a little ETH for gas.
        </li>
        <li>
          <strong>To practice:</strong> a wallet on Base Sepolia with test USDC. Only the network and the asset change:
          see <a href="#networks">other networks</a>.
        </li>
      </ul>

      <h2>1. Install</h2>
      <pre>
        <code>{`npm install @gloamtrade/sdk viem
npm install snarkjs   # only for Groth16 proofs: some testnets, and the old vaults`}</code>
      </pre>

      <h2>2. Get the prover</h2>
      <p>
        Every deposit and spend needs a proof. The mainnet vaults check post-quantum proofs: hash-based, with no trusted
        setup. You need three files from <code>https://www.gloam.trade/circuits</code>. The SDK pins the SHA-256 of
        each, so check them before use.
      </p>
      <pre>
        <code>{`import {
  GLOAM_ARTIFACTS_URL, PQ_ARTIFACTS, CIRCUIT_SHA256,
  pqProver, pqWasmBackend, type PqCircuit,
} from "@gloamtrade/sdk";

// fetch a file and refuse it unless its SHA-256 is the pinned one
async function pinned(file: string, sha256: string): Promise<Uint8Array> {
  const bytes = new Uint8Array(await (await fetch(\`\${GLOAM_ARTIFACTS_URL}/\${file}\`)).arrayBuffer());
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  if (hex !== sha256) throw new Error(\`\${file} does not match its pin\`);
  return bytes;
}

// the prover itself; keep it for every proof
const backend = await pqWasmBackend(await pinned(PQ_ARTIFACTS.prover.file, PQ_ARTIFACTS.prover.sha256));

// a prover for one circuit: "shield", "transfer" or "unshield"
const pqProve = (circuit: PqCircuit) =>
  pqProver({
    backend,
    circuit,
    load: async () => ({
      blob: await pinned(PQ_ARTIFACTS.blob[circuit].file, PQ_ARTIFACTS.blob[circuit].sha256),
      wasm: await pinned(\`\${circuit}.wasm\`, CIRCUIT_SHA256.wasm[circuit]),
    }),
  });`}</code>
      </pre>

      <h2>3. Deposit</h2>
      <p>
        <code>buildShieldBoundIntent</code> makes a note, your private balance, and its proof. You approve the token,
        then sign the call. <strong>Keep <code>note.secret</code>.</strong> It is the only way to spend the note, and
        losing it loses the money.
      </p>
      <pre>
        <code>{`import {
  mainnetNetwork, pqNetwork, buildShieldBoundIntent,
  RH_MAINNET_USDG, gloamReadTransport,
} from "@gloamtrade/sdk";
import { createWalletClient, createPublicClient, http, parseUnits, erc20Abi } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const SHIELD_BOUND_ABI = [{
  type: "function",
  name: "shieldBound",
  stateMutability: "payable",
  inputs: [
    { name: "asset", type: "address" },
    { name: "amount", type: "uint256" },
    { name: "commitment", type: "bytes32" },
    { name: "proof", type: "bytes" },
  ],
  outputs: [],
}] as const;

// Robinhood Chain, pointed at its post-quantum vault
const net = pqNetwork(mainnetNetwork("robinhood")!);

const account = privateKeyToAccount(process.env.PRIVATE_KEY as \`0x\${string}\`);
const wallet = createWalletClient({ account, chain: net.chain, transport: http(net.rpcUrl) });
const publicClient = createPublicClient({ chain: net.chain, transport: gloamReadTransport(net) });

const amount = parseUnits("25", 6);   // 25 USDG

const intent = await buildShieldBoundIntent({
  chainId: net.chainId,
  poolAddress: net.pool,         // left out, it would be the old vault
  asset: RH_MAINNET_USDG,
  amountWei: amount,
  prover: pqProve("shield"),
});

// PERSIST THIS before you send
saveSecret(intent.note.commitment, intent.note.secret);

const approval = await wallet.writeContract({
  address: RH_MAINNET_USDG, abi: erc20Abi, functionName: "approve", args: [net.pool, amount],
});
await publicClient.waitForTransactionReceipt({ hash: approval });

const hash = await wallet.writeContract({
  address: intent.exec.poolAddress,
  abi: SHIELD_BOUND_ABI,
  functionName: "shieldBound",
  args: [RH_MAINNET_USDG, amount, intent.note.commitment, intent.exec.args[3] as \`0x\${string}\`],
});
await publicClient.waitForTransactionReceipt({ hash });`}</code>
      </pre>
      <p>
        When the receipt says <code>success</code>, you hold a private balance. The deposit itself is public: your
        wallet, the token and the amount.
      </p>

      <h2>4. Cash out</h2>
      <p>
        Rebuild the vault&apos;s tree from the chain, prove your note is in it, and let Gloam&apos;s relay send the cash
        out. The relay pays the gas and your wallet does not appear. It can&apos;t change the amount or the address,
        because the proof fixes both.
      </p>
      <pre>
        <code>{`import { buildUnshieldIntent, syncTree, relayIntent } from "@gloamtrade/sdk";

const synced = await syncTree(publicClient, { pool: net.pool, fromBlock: net.deployBlock });
const path = await synced.pathForCommitment(intent.note.commitment);
if (!path) throw new Error("note not found in the tree yet");

const exit = await buildUnshieldIntent({
  chainId: net.chainId,
  poolAddress: net.pool,
  asset: RH_MAINNET_USDG,
  secretHex: intent.note.secret,
  amountWei: amount,             // the whole note
  to: account.address,           // public
  path,
  prove: pqProve("unshield"),
});

const cashOut = await relayIntent(exit);`}</code>
      </pre>
      <p>
        The address, the token and the amount are public. Which deposit paid for it is not. The vault keeps{" "}
        {CASH_OUT_FEE_PERCENT}: <code>cashOutFee(amount)</code> gives the figure.
      </p>
      <p>
        <strong>To send it from your own wallet,</strong> split it first: a payment or cash-out proof is about 152 KB,
        too large for one transaction on most chains. <code>stagePlan(chainId, pool, data)</code> returns the parts to
        write through <code>GloamProofStage</code>, then the call to send last. Never approve that contract or send it
        funds. A deposit proof is about 61 KB and fits in one.
      </p>

      <h2 id="networks">Other networks</h2>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Network</th>
              <th>Use</th>
              <th>Asset</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Tempo</td>
              <td>
                <code>pqNetwork(mainnetNetwork(&quot;tempo&quot;)!)</code>
              </td>
              <td>
                <code>TEMPO_USDCE</code>
              </td>
            </tr>
            <tr>
              <td>Base</td>
              <td>
                <code>pqNetwork(mainnetNetwork(&quot;base&quot;)!)</code>
              </td>
              <td>
                <code>BASE_USDC</code>
              </td>
            </tr>
            <tr>
              <td>Ethereum</td>
              <td>
                <code>pqNetwork(mainnetNetwork(&quot;ethereum&quot;)!)</code>
              </td>
              <td>
                <code>ETHEREUM_USDC</code>. For USDT, send the approvals <code>approvalSteps</code> gives you
              </td>
            </tr>
            <tr>
              <td>Base Sepolia, a testnet</td>
              <td>
                <code>pqNetwork(testnetNetwork(&quot;base&quot;)!)</code>
              </td>
              <td>
                <code>BASE_SEPOLIA_USDC</code>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p>
        <strong>The other testnets still check Groth16 proofs.</strong> There, prove with{" "}
        <code>artifactProver(circuitArtifactUrls(&quot;shield&quot;, net.chainId))</code>, which picks the right keys. In
        node, download the files, check them against <code>CIRCUIT_SHA256</code> and pass their paths.
      </p>

      {ELYSIUM && (
        <>
          <h3 id="native-hype">A native coin, such as HYPE on Elysium</h3>
          <p>
            Pass <code>NATIVE_ASSET</code>, skip the approval, and send the amount as <code>value</code>. Pass a{" "}
            <code>client</code> too, so the SDK reads the vault&apos;s live limit. HYPE takes up to 12 per deposit. This
            works from 0.14.0.
          </p>
          <pre>
            <code>{`const net = pqNetwork(mainnetNetwork("elysium")!);

const intent = await buildShieldBoundIntent({
  chainId: net.chainId,
  poolAddress: net.pool,
  client: publicClient,          // reads the live HYPE limit
  asset: NATIVE_ASSET,
  amountWei: parseEther("1"),    // 1 HYPE
  prover: pqProve("shield"),
});
// then shieldBound as above, with value: intent.exec.valueWei`}</code>
          </pre>
        </>
      )}

      <h2 id="old-notes">A note from an old vault</h2>
      <p>
        Notes made before the move to post-quantum vaults (9 December 2026) sit in <code>net.legacyPool</code>, which
        checks Groth16 proofs. Move one across with <code>buildVaultMove</code>, or cash it out there with{" "}
        <code>artifactProver(circuitArtifactUrls(&quot;unshield&quot;, net.chainId))</code>. Either way the old
        vault&apos;s cash-out fee comes off.
      </p>

      <h2>Next</h2>
      <ul>
        <li>
          <Link href="/docs/sdk#receive">Take payments</Link> and credit each one by its note.
        </li>
        <li>
          <Link href="/docs/agents">Give an agent a private balance</Link>, under limits.
        </li>
        <li>
          <Link href="/docs/threat-model">Security and trust</Link>: what was reviewed, what was not, and what can go
          wrong.
        </li>
      </ul>
    </DocsLayout>
  );
}
