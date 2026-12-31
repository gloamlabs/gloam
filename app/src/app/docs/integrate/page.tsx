import type { Metadata } from "next";
import Link from "next/link";
import { DocsLayout } from "@/components/DocsLayout";
import { CASH_OUT_FEE_BPS, CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { PQ_MAINNET } from "@/lib/proofSystemCopy";
import { gloamCashoutVaults } from "@gloamtrade/sdk";

/** The fee on the sample's 100 USDG cash out, from the live rate. */
const EXAMPLE_FEE = (100 * CASH_OUT_FEE_BPS) / 10_000;

export const metadata: Metadata = {
  title: "Agent kits and x402",
  description:
    "Add private payments to an agent kit, sell to agents over x402, run Gloam on Virtuals, and put private payment receipts in your own merkle root.",
  alternates: { canonical: "/docs/integrate" },
};

const REPO = "https://github.com/gloamlabs/gloam/tree/main";
const PACK = `${REPO}/examples/agent-kit-tools`;
const SELLER_GUIDE = `${PACK}#sell-with-private-x402`;
const PLUGIN = `${REPO}/packages/game-plugin-gloam`;
const PROVIDER = `${REPO}/examples/virtuals-acp-provider`;
const SAN_VERANO = `${REPO}/examples/san-verano`;

/** Gloam's vaults on Robinhood Chain a gloam-cashout payment can come from: the first one, and its post-quantum vault once deployed. */
const CASHOUT_VAULTS = gloamCashoutVaults();

const ext = { target: "_blank", rel: "noreferrer" } as const;

const TOOLS: [string, string, string][] = [
  ["gloam_balance", "Private balance per asset, the agent's Gloam address, and what its limits leave today", "Nothing"],
  ["gloam_receive", "Picks up payments sent to the agent and secures each one", "A private transfer"],
  ["gloam_preview_shield", "Deposit from the wallet", "Wallet, asset and amount"],
  ["gloam_preview_pay", "Pay a Gloam address or a payment request link", "A private transfer"],
  ["gloam_preview_claim_link", "Pay someone with no Gloam address. The link goes to your code, never to the model", "A private transfer"],
  ["gloam_preview_cash_out", "Pay out to a 0x address", "Asset, amount and recipient"],
  ["gloam_preview_prove_funds", "Prove the agent holds at least an amount, for one named reader", "Nothing"],
  ["gloam_preview_pay_x402", "Pay a URL that answers 402 with a Gloam price", "A private transfer, or the cash out for gloam-cashout"],
  ["gloam_execute", "Run a preview, once", "What the preview said"],
  ["gloam_verify_proof", "Check a proof of funds or payment", "Nothing"],
];

const FUNCTIONS: [string, string, string][] = [
  ["gloam_private_balance", "refresh?", "Balances, the agent's Gloam address and what its limits leave today"],
  ["gloam_add_privately", "amount, asset?", "Deposit from the agent's wallet"],
  ["gloam_pay_privately", "to, amount?, asset?, note?, seal_to?", "Pay a Gloam address, a request link, or by claim link"],
  ["gloam_receive", "mode, amount?, asset?, note?, claim_link?", "Share an address, make a request, pick up payments, or claim a link"],
  ["gloam_cash_out", "amount, to, asset?", "Pay out to a 0x address"],
  ["gloam_prove_funds", "at_least, for, asset?, expires_in_hours?", "Prove the agent holds at least an amount"],
  ["gloam_verify_proof", "proof", "Check a proof of funds or payment"],
];

const CHECKS: [string, string, string][] = [
  ["leaf", "The leaf recomputes from the record", "Nothing"],
  ["fields", "The asset and amounts match the proof", "Nothing"],
  ["context", "The label, expiry, chain and vault are the ones sealed in the proof", "Nothing"],
  ["vault", "It names Gloam's vault on that chain, and the chain is a mainnet", "Nothing"],
  ["snark", "The proof verifies against the receipt checking key", "verifySnark"],
  ["chain", "The client reads the record's chain", "client"],
  ["root", "The vault has had the proof's root", "client"],
  ["payment", "The transaction made this note as the payment, not as change", "client"],
];

const CALLS: [string, string, string][] = [
  ["approve(address,uint256)", "0x095ea7b3", "Each token. Spender is the vault, for the exact deposit"],
  ["shieldBound(address,uint256,bytes32,bytes)", "0x67e763e0", "Vault. Deposit"],
  ["transfer(bytes,bytes32,bytes32,bytes32[2])", "0xd02dddd1", "Vault. Private payment, and a payee securing one"],
  ["unshield(bytes,bytes32,bytes32,address,address,uint256)", "0x67cca6c5", "Vault. Cash out"],
  ["postMemo(bytes32,bytes)", "0x82301844", "Payment board. Optional, helps the payee find the payment"],
];

export default function DocsIntegratePage() {
  return (
    <DocsLayout
      title="Agent kits and x402"
      lede="For teams that build for other people's agents: agent kits, x402 marketplaces, Virtuals agents, and networks that post a merkle root of their records. To give one agent a private balance, start with AI agents."
      quickLinks={[
        { href: "#tool-pack", label: "Tool pack" },
        { href: "#marketplaces", label: "Sell over x402" },
        { href: "#virtuals", label: "Virtuals agents" },
        { href: "#commitments", label: "Payment receipts" },
      ]}
    >
      <h2 id="paths">Pick a path</h2>
      <ul>
        <li>
          <strong>You have an agent kit with its own wallet and approvals.</strong> Use the <a href="#tool-pack">tool pack</a>.
        </li>
        <li>
          <strong>Your kit runs MCP servers.</strong> <a href="#mcp">Bundle ours</a>, with no code.
        </li>
        <li>
          <strong>You sell to agents over x402.</strong> Use the <a href="#marketplaces">seller helper</a>, or{" "}
          <a href="#gloam-cashout">gloam-cashout</a> if you pay out to a public address.
        </li>
        <li>
          <strong>Your agents run on Virtuals.</strong> Use the <a href="#virtuals">plugin</a>.
        </li>
        <li>
          <strong>You post a merkle root of your records.</strong> Add <a href="#commitments">payment receipts</a> to it.
        </li>
        <li>
          <strong>You want your own flow.</strong> Use the <Link href="/docs/sdk">SDK</Link>.
        </li>
      </ul>

      {/* ─────────────────────────  tool pack  ───────────────────────── */}
      <h2 id="tool-pack">The tool pack</h2>
      <p>
        A small TypeScript pack in{" "}
        <a href={PACK} {...ext}>
          our repo
        </a>
        . Each tool is a name, a description, a JSON schema and one <code>call</code>, so it fits MCP, the Anthropic or OpenAI
        tool formats, or your own registry.
      </p>
      <pre>
        <code>{`import { createGloamToolPack } from "./agent-kit-tools/src/index.js";

const gloam = createGloamToolPack({
  network: "robinhood-mainnet",
  sender: myKitWallet,              // anything with an address and sendCalls(calls)
  limits: { recipients: "any", assets: { USDG: { maxPerPayment: "50", maxPerDay: "200" } } },
  onClaimLink: (c) => deliverToUser(c.link),        // bearer secrets go to your code
  onSign: async (calls, ctx) => showApproval(ctx.action, calls),
  apiKey: process.env.GLOAM_API_KEY,                // counts your volume to you
});

for (const t of gloam.definitions) {
  registerTool(t.name, t.description, t.inputSchema, (input) => gloam.call(t.name, input));
}`}</code>
      </pre>
      <div className="overflow-x-auto">
        <table className="min-w-[640px]">
          <thead>
            <tr>
              <th>Tool</th>
              <th>What it does</th>
              <th>Public on chain</th>
            </tr>
          </thead>
          <tbody>
            {TOOLS.map(([name, does, chain]) => (
              <tr key={name}>
                <td>
                  <code>{name}</code>
                </td>
                <td>{does}</td>
                <td>{chain}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 id="preview">Preview, then execute</h3>
      <p>
        Anything that moves money, or shows something about it, takes two calls. A preview says exactly what will happen.
        Nothing moves until <code>gloam_execute</code> runs it.
      </p>
      <pre>
        <code>{`{
  "status": "preview",
  "previewId": "pv_Xq3...",
  "digest": "sha256:9c1e...",
  "action": "cash_out",
  "summary": "Cash out 100 USDG to 0xAbc... on Robinhood Chain mainnet: ${100 - EXAMPLE_FEE} USDG arrives after the ${CASH_OUT_FEE_PERCENT} fee.",
  "details": { "amount": "100 USDG", "to": "0xAbc...", "receives": "${100 - EXAMPLE_FEE} USDG", ... },
  "walletSigns": [],
  "submittedBy": "the Gloam relay, which pays the gas (your wallet does not appear next to it)"
}`}</code>
      </pre>
      <ul>
        <li>
          <strong>Execute runs the preview, not new input.</strong> The digest covers the amount, asset, recipient, network and
          fee.
        </li>
        <li>
          <strong>Once.</strong> A second execute returns the same result. A preview expires after 10 minutes, and a cash out
          whose fee changed is refused.
        </li>
        <li>
          <strong>Your wallet signs only deposits,</strong> for exactly the previewed amount. Payments and cash outs are proven
          on your machine and sent by the relay, which can&apos;t redirect them.
        </li>
      </ul>

      <h3 id="secrets">Secrets</h3>
      <p>
        A note&apos;s secret is the money. Notes stay in an encrypted store on your side (AES-256-GCM), a file by default or
        your own through <code>noteBackend</code>. Every tool result is checked for secrets before it leaves, and claim links
        go only to <code>onClaimLink</code>. Limits are checked before anything is signed. This code enforces them, not the
        vault.
      </p>

      <h2 id="mcp">Bundle the Gloam MCP server</h2>
      <pre>
        <code>{`{
  "mcpServers": {
    "gloam": {
      "command": "npx",
      "args": ["-y", "@gloamtrade/mcp"],
      "env": { "GLOAM_ENV_FILE": "/home/agent/.gloam/agent.env" }
    }
  }
}`}</code>
      </pre>
      <p>
        Keys and limits go in that file, not in the client config. Its tools run directly, so the approval step is your MCP
        client&apos;s. It has no claim link, cash out or proof of funds tool yet. The tools and limits are on{" "}
        <Link href="/docs/agents">AI agents</Link>.
      </p>

      {/* ─────────────────────────  x402  ───────────────────────── */}
      <h2 id="marketplaces">Sell to agents over x402</h2>
      <p>
        Keep your standard x402 price and add a Gloam price next to it. Agents that can pay privately do. The rest pay as
        before.
      </p>
      <pre>
        <code>{`import { generateReceiveKey } from "@gloamtrade/sdk";
import { createGloamSeller, protectWithGloam } from "./agent-kit-tools/src/index.js";

const seller = createGloamSeller({
  receiveKey: await generateReceiveKey(),        // keep privateJwk on the server
  network: "robinhood-mainnet",
  saveNote: (fresh) => db.insert("gloam_notes", fresh),  // the swept money
});

export const GET = protectWithGloam({
  seller,
  price: () => ({ amount: "0.25", asset: "USDG" }),
  handler: quoteHandler,
  standard: withStandardX402(quoteHandler),      // your existing x402 middleware
});`}</code>
      </pre>
      <ul>
        <li>
          <strong>Standard clients are not affected.</strong> The Gloam price rides in its own{" "}
          <code>X-Payment-Required</code> header, and also in <code>PAYMENT-REQUIRED</code> on x402 v2.
        </li>
        <li>
          <strong>Paying privately takes a client that knows <code>gloam-private</code>:</strong> the tool pack, the Gloam MCP
          server or the SDK. There is no plugin for the standard x402 SDKs today.
        </li>
        <li>
          <strong>It secures the payment, then serves.</strong> The buyer could spend the payment back until the seller moves
          it, so the helper moves it into a note only the seller knows.
        </li>
        <li>
          <strong>A payment is good for one route, at one price, for a short time.</strong> It is refused more than{" "}
          <code>maxTimeoutSeconds</code> (120 by default) after its stamp. A refused payment stays with the payer.
        </li>
      </ul>
      <p>
        The{" "}
        <a href={SELLER_GUIDE} {...ext}>
          seller guide
        </a>{" "}
        has the full 402 answer and an Express version.
      </p>

      <h2 id="gloam-cashout">Private payer, public payee (gloam-cashout)</h2>
      <p>
        For gateways that pay out to a public address, such as a creator&apos;s splitter, in USDG on Robinhood Chain. The agent
        cashes out from its private balance straight to that address. The chain shows USDG leaving the vault to the payee. It
        does not show the agent&apos;s wallet, or which deposit paid for it.
      </p>
      <p>
        <strong>1. Quote.</strong> Add one entry to <code>accepts</code>, next to <code>exact</code>:
      </p>
      <pre>
        <code>{`{
  "scheme": "gloam-cashout",
  "network": "eip155:4663",
  "asset": "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168",   // USDG
  "payTo": "0xYourSplitter",
  "amount": "1005063",          // G, base units (6 decimals)
  "quoteId": "q_9f8e7d6c",      // secret, one per 402
  "maxTimeoutSeconds": 120      // optional; expiresAt (unix seconds) works too
}`}</code>
      </pre>
      <ul>
        <li>
          <strong>G is gross.</strong> <code>G = ceil(price * 10000 / (10000 - bps)) + tag</code>. <code>bps</code> is the
          vault&apos;s live <code>withdrawFeeBps()</code> ({CASH_OUT_FEE_BPS} today), and <code>tag</code> is 1 to 9999. The
          vault keeps its fee and <code>payTo</code> gets at least the price.
        </li>
        <li>
          <strong>G must be unique among your open quotes to a <code>payTo</code>.</strong> The chain shows G, not the quote id.
          A unique tag is not enough: at 50 bps, price 10000 with tag 7 and price 5000 with tag 5032 both give 10058.{" "}
          <code>reserveCashoutGross</code> reads the fee and picks a free G. Every instance of your gateway must share one store.
        </li>
        <li>
          <strong>Price each quote fresh.</strong> The fee can change on a 3-day timelock.
        </li>
      </ul>
      <p>
        <strong>2. The agent pays</strong> by cashing out exactly G to <code>payTo</code>, then retries with a header that holds
        only the public transaction hash and your quote id:
      </p>
      <pre>
        <code>{`X-PAYMENT: base64(JSON.stringify({ scheme: "gloam-cashout", txHash, quoteId }))`}</code>
      </pre>
      <p>
        <strong>3. Check it, then serve:</strong>
      </p>
      <pre>
        <code>{`import { reserveCashoutGross, buildGloamCashoutRequirement, cashoutGrossKey, verifyGloamCashout } from "@gloamtrade/sdk";

// quote: \`open\` maps cashoutGrossKey(payTo, G) to a quoteId, in a store all your instances share
const q = await reserveCashoutGross({ payTo: splitter, price, reserve: (key) => open.claim(key, quoteId) });
const entry = buildGloamCashoutRequirement({ payTo: splitter, gross: q.gross, quoteId });

// paid retry: find the quote by the header's quoteId, then
const holder = await open.get(cashoutGrossKey(splitter, q.gross));
const v = await verifyGloamCashout({
  txHash,
  quote: { payTo: splitter, gross: q.gross, price, issuedAt, windowSec: 300, quoteId },
  openQuoteIds: holder ? [holder] : [],
});
if (v.ok && (await markUsed(txHash))) serve();   // the used-hash store is yours`}</code>
      </pre>
      <p>
        <code>verifyGloamCashout</code> checks that the quote is the only open one at its <code>payTo</code> and G, that the
        receipt succeeded on chain 4663, that a Gloam vault emitted{" "}
        <code>Unshielded(nullifier, asset, to, amount)</code> for exactly G, that the same vault sent <code>payTo</code> at least
        the price, and that the block falls in the quote window. <strong>It does not check for replays.</strong> Record each
        hash when you grant access, and refuse it after that.
      </p>
      <p>
        Checking it without the SDK? The same event from any other contract does not count. Gloam&apos;s vaults on Robinhood
        Chain are{" "}
        {CASHOUT_VAULTS.map((v, i) => (
          <span key={v}>
            {i > 0 ? " and " : ""}
            <code className="break-all">{v}</code>
          </span>
        ))}
        .
      </p>
      <p>
        The tool pack, the MCP server&apos;s <code>gloam_fetch_paid</code> and <code>GloamAgent.payX402Cashout</code> pay this,
        and all three need a <code>maxAmount</code>. If a 402 offers both schemes they pay <code>gloam-private</code>, unless
        told otherwise.
      </p>

      {/* ─────────────────────────  virtuals  ───────────────────────── */}
      <h2 id="virtuals">Virtuals agents</h2>
      <p>
        <a href={PLUGIN} {...ext}>
          <code>@gloamtrade/game-plugin-gloam</code>
        </a>{" "}
        gives an agent built on GAME a private balance and private payments. Gloam makes it. It is not a Virtuals product.
      </p>
      <pre>
        <code>{`// pnpm add @gloamtrade/game-plugin-gloam @virtuals-protocol/game
import { GameAgent } from "@virtuals-protocol/game";
import GloamPlugin from "@gloamtrade/game-plugin-gloam";

const gloam = new GloamPlugin({
  limits: {
    recipients: "any",
    assets: { USDC: { maxPerPayment: "5", maxPerDay: "20" } },
  },
  // Claim links are the money itself: they come to your code, never to the planner.
  onClaimLink: (c) => deliverSomehow(c.link),
});

const agent = new GameAgent(process.env.GAME_API_KEY!, {
  name: "Private Treasurer",
  goal: "Pay suppliers privately and prove funds when asked.",
  description: "Pays and gets paid with Gloam.",
  workers: [gloam.getWorker()],
});
await agent.init();
await agent.run(10, { verbose: true });`}</code>
      </pre>
      <pre>
        <code className="language-bash">{`# base is Base Sepolia, a testnet, and the default. Or robinhood-mainnet, base-mainnet, tempo-mainnet.
GLOAM_NETWORK=base
# The wallet that holds public funds and signs deposits.
GLOAM_AGENT_PRIVATE_KEY=0x...
# Or pass limits in code.
GLOAM_LIMITS_FILE=./limits.json`}</code>
      </pre>
      <div className="overflow-x-auto">
        <table className="min-w-[640px]">
          <thead>
            <tr>
              <th>Function</th>
              <th>Arguments</th>
              <th>What it does</th>
            </tr>
          </thead>
          <tbody>
            {FUNCTIONS.map(([name, args, does]) => (
              <tr key={name}>
                <td>
                  <code>{name}</code>
                </td>
                <td>{args}</td>
                <td>{does}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul>
        <li>
          <strong>Nothing moves without limits.</strong> Each asset has its own caps, per payment and per rolling 24 hours, on
          payments and cash outs. A refusal comes back with a code, such as <code>limits_unset</code>, <code>over_daily</code>{" "}
          or <code>recipient_not_allowed</code>. The plugin enforces them, not the vault, so they don&apos;t bind someone who
          holds the agent&apos;s key.
        </li>
        <li>
          <strong>The planner is a hosted model.</strong> It never sees a key, a note or a claim link. It does see amounts,
          hashes, Gloam addresses and proofs. <code>shareBalances: false</code> keeps balances from it.
        </li>
        <li>
          <strong>One payment spends one note,</strong> so the most it can be is <code>largestPayment</code>.
        </li>
        <li>
          <strong>Versions up to 0.5.1 use Gloam&apos;s original vaults,</strong> not the post-quantum ones. On Robinhood Chain,
          Base and Tempo their address is <code className="break-all">0x39e28cde55cab798874746ac52cb4b5cc99a0194</code>.
        </li>
        <li>
          <strong>ACP wallets need a policy change.</strong> The default policy, <code>ACP_ONLY</code>, blocks the vault. Allow
          that address and the token&apos;s approve in Virtuals&apos; dashboard, or give the plugin its own key.
        </li>
      </ul>

      <h3 id="acp">Private payouts on ACP</h3>
      <p>
        <a href={PROVIDER} {...ext}>
          <code>examples/virtuals-acp-provider</code>
        </a>{" "}
        is a provider agent with one service. A client hires it with a list of who to pay, it pays each one privately, and it
        delivers a proof of each payment, sealed to the client. Its fee is 0.5%, at least 0.05. It is example code: testnet only
        for now, and not registered on ACP.
      </p>
      <ul>
        <li>
          <strong id="public">Still public:</strong> the ACP job, its client and provider, the fee in escrow, the payout total,
          the deliverable&apos;s hash, and the provider&apos;s deposits and cash outs.
        </li>
        <li>
          <strong>Private:</strong> who was paid, and how much each. Virtuals&apos; backend stores the job&apos;s messages, so
          send the list as <code>sealedPayouts</code> with a <code>replyTo</code> to keep it from reading them.
        </li>
        <li>
          <strong>Easy to undo:</strong> a recipient who cashes out the exact amount right away can be matched by amount and
          time.
        </li>
      </ul>

      {/* ─────────────────────────  commitments  ───────────────────────── */}
      <h2 id="commitments">Payment receipts in your merkle root</h2>
      <p>
        Some agent networks and games post a merkle root of their records on chain, so anyone can check them. A private payment
        can be one of those records. The payment stays private, its receipt becomes one <code>bytes32</code> leaf, and whoever
        holds the record can check it later.
      </p>
      <h3 id="pay">Pay, prove, and make the leaf</h3>
      <pre>
        <code>{`import {
  mainnetNetwork, pqNetwork, buildPrivatePaymentWithReceipt, buildPaymentReceipt,
  relayIntent, relayMemo, syncTree, proveGroth16,
} from "@gloamtrade/sdk";

const net = pqNetwork(mainnetNetwork("robinhood")!);   // the post-quantum vault

const pay = await buildPrivatePaymentWithReceipt({
  payTo: supplierTag,                      // the payee's gloamr2.… address
  chainId: net.chainId,
  poolAddress: net.pool,                   // left out, it would be the old vault
  asset: usdg.address,
  amountWei: parseUnits("25", 6),
  from: { secretHex: note.secret, amountWei: note.amount, path },  // the payer's private note
  prove: transferProver,                   // pqProver for "transfer"
  note: "order 8812",                      // only the payee reads it
  receipt: { verifier: "nightly-root:sale:8812" },  // your label, sealed into the proof
});
await save(pay.changeNote);                // the rest of the agent's balance

const txHash = await relayIntent(pay.intent);
await client.waitForTransactionReceipt({ hash: txHash });
if (pay.memo) {                            // helps the payee find it
  const [paymentCommitment, memo] = pay.memo.args;
  await relayMemo({ chainId: net.chainId, paymentCommitment, memo });
}

// prove it. This works after the payee has moved the payment too
const synced = await syncTree(client, { pool: net.pool, fromBlock: net.deployBlock });
const record = await buildPaymentReceipt({
  plan: pay.receiptPlan,
  path: (await synced.pathForCommitment(pay.paymentNote.commitment))!,
  txHash,
  // receipt proofs are Groth16 on the ceremony's final keys, checked off chain
  prove: (input) => proveGroth16(input, "receipt.wasm", "final/receipt_final.zkey"),
});

record.leaf   // the bytes32 for tonight's root. Keep the record off chain; it holds no secret`}</code>
      </pre>
      <p>
        The payment is final only once the payee has <Link href="/docs/sdk#receive">moved it</Link> into a note only they know.
      </p>

      <h3 id="leaf">The leaf</h3>
      <pre>
        <code>{`bytes32 leaf = keccak256(abi.encode(   // abi.encode, not encodePacked
  "gloam.receipt-leaf.v1",             // string
  chainId,                             // uint256
  pool,                                // address, the vault
  txHash,                              // bytes32, the payment's transaction
  signals                              // uint256[7]: root, commitment, asset, minAmount, reveal, shownAmount, context
));`}</code>
      </pre>
      <p>
        In TypeScript: <code>paymentReceiptLeaf(record)</code>. <code>context</code> also commits to your label and the expiry.
        If your tree hashes its leaves again, hash this one the same way.
      </p>

      <h3 id="check">Check a record</h3>
      <pre>
        <code>{`import { checkPaymentReceipt, verifyGroth16 } from "@gloamtrade/sdk";
import receiptVkey from "./receipt_vkey.json";   // gloam.trade/circuits/final/receipt_vkey.json on mainnet

// The chains you accept, mainnets only. Never build the client from record.chainId alone.
const ACCEPT = { 8453: baseClient, 4663: robinhoodClient };
const client = ACCEPT[record.chainId];
if (!client) throw new Error("We don't take payments on that chain.");

const result = await checkPaymentReceipt(record, {
  leaf: leafFromYourRoot,
  verifySnark: (signals, proof) => verifyGroth16(receiptVkey, signals, proof),
  client,                                          // a viem PublicClient on the record's chain
});`}</code>
      </pre>
      <p>
        <code>result.ok</code> is true only when all eight checks ran and passed. Check that the leaf is in your root with your
        own merkle proof.
      </p>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Check</th>
              <th>What it confirms</th>
              <th>Needs</th>
            </tr>
          </thead>
          <tbody>
            {CHECKS.map(([id, confirms, needs]) => (
              <tr key={id}>
                <td>
                  <code>{id}</code>
                </td>
                <td>{confirms}</td>
                <td>{needs}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ul>
        <li>
          <strong>A testnet record is never ok by default,</strong> since test money is free. Pass{" "}
          <code>allowTestnet: true</code> only while you test.
        </li>
        <li>
          <strong>A receipt does not show who got paid.</strong> Payer and payee can make the same proof. Who it was for comes
          from your record and its label.
        </li>
        <li>
          <strong>A record shows what is in it:</strong> its asset, its minimum amount (or the exact one, if you chose that) and
          its transaction. Publish only the root to keep it private.
        </li>
        <li>
          <strong>Records expire,</strong> after 30 days by default. That is reported as <code>expired</code>, apart from{" "}
          <code>ok</code>.
        </li>
        <li>
          <strong>No contract checks receipt proofs yet.</strong> A contract can recompute the leaf and your merkle path. The
          proof itself is checked off chain.
        </li>
      </ul>
      <p>
        <a href={SAN_VERANO} {...ext}>
          <code>examples/san-verano</code>
        </a>{" "}
        runs the whole flow with no keys and no network.
      </p>

      <h3 id="allowlist">What an agent signs</h3>
      <p>
        If your agents sign only from an allowlist, <code>agentSigningAllowlist(&#123; chainId, assets &#125;)</code> returns
        every call, with its contract and rules. Native value is 0 on each one.
      </p>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Call</th>
              <th>Selector</th>
              <th>On</th>
            </tr>
          </thead>
          <tbody>
            {CALLS.map(([call, selector, on]) => (
              <tr key={selector}>
                <td>
                  <code>{call}</code>
                </td>
                <td>
                  <code>{selector}</code>
                </td>
                <td>{on}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        An agent that signs its own vault transfer is that transaction&apos;s sender. The amount and the payee stay hidden, but
        not that it paid someone privately. The relay sends it instead, as above.
      </p>

      <h2 id="counted">Get your integration counted</h2>
      <p>
        Make a key at <Link href="/partners/dashboard">/partners/dashboard</Link> and pass it as <code>apiKey</code> to the tool
        pack or the seller helper. What your kit brings in then counts to you, and you can{" "}
        <Link href="/docs/partners#interface-fee">set your own fee</Link>.
      </p>

      <h2 id="reviewed">Has it been reviewed?</h2>
      <p>
        Kann Audits reviewed the original vault contracts (<Link href="/security">report, 1 November 2026</Link>). The plugin,
        the SDK, the relay and the circuits were not part of that review
        {PQ_MAINNET ? ", and the post-quantum parts have had internal testing only" : ""}. The tool pack and the seller helper
        are new. Read them before you trust them with money, and start on small limits. More on{" "}
        <Link href="/docs/threat-model">Security and trust</Link>.
      </p>
    </DocsLayout>
  );
}
