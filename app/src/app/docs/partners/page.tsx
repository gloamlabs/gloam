import { X_HANDLE, X_URL } from "@/lib/gloamX";
import type { Metadata } from "next";
import Link from "next/link";
import { pqSwapsLiveAnywhere, swapsPausedForMove } from "@/lib/vaultSwap";
import { DocsLayout } from "@/components/DocsLayout";
import { ELYSIUM } from "@/lib/elysium";
import { BNB } from "@/lib/bnb";
import { PUBLIC_MEMPOOL_CHAINS } from "@/lib/partnerCode";
import { SWAP_REF_MAX, SWAP_REF_WORDS, swapNetworks } from "@/lib/swapLink";
import { CASH_OUT_FEE_BPS, CASH_OUT_FEE_PERCENT } from "@/lib/cashOutFee";
import { DEFAULT_MAX_GAS_GWEI } from "@/lib/relay/gasCeiling";

/** Where a swap link fills in a swap now (lib/swapLink): the docs follow each network's switch. */
const SWAP_NETWORKS = swapNetworks();

export const metadata: Metadata = {
  title: "Partner API",
  description:
    "Add private payments to your app with a Gloam API key, or a link with your partner code. Set your own fee, see what you bring in, and every endpoint with curl examples.",
};

const ERRORS: [string, number | string, string][] = [
  ["missing_key", 401, "No Authorization header. Send Authorization: Bearer gloam_live_... (mainnet) or gloam_test_... (testnet)"],
  ["invalid_key", 401, "Not a Gloam key, or a key that was revoked or rotated."],
  ["key_env_mismatch", 403, "A live key on a testnet, or a test key on a mainnet."],
  ["rate_limited", 429, "Over 300 requests in a minute for this key. Retry-After says when to retry."],
  ["invalid_json", 400, "The body is not a JSON object."],
  ["bad_request", 400, "A relay field is malformed (proof, root, nullifier, commitments, asset, to, amount, memo). Relayed memos are capped at 2,048 bytes."],
  [
    "network",
    400,
    `chainId is not a network the relay serves (${[4663, 4217, 8453, 1, ...(ELYSIUM ? [ELYSIUM.chainId] : []), ...(BNB ? [BNB.chainId] : [])].join(", ").replace(/, (\d+)$/, " or $1")} on mainnet; 46630, 42431, 84532 or 11155111 on testnet).`,
  ],
  ["bad_action", 400, "action is not transfer, unshield, memo, swap or swapExit."],
  ["no_swap, swap_router, swap_asset, same_asset, BadRoute", 400, "Private swaps are not live on that network, or the router, an asset or the route is not one Gloam knows there."],
  ["SwapExpired, swap_router_old", 409, "The swap's time ran out, or it was made for an earlier router. Get a new quote and prove again."],
  ["swap_small, swaps_paused, note_wait", "422 or 429", "On a chain where gas is dear, the swap is under the relay's floor, or the relay is pausing swaps or this note for the hour. Nothing was sent."],
  ["unshield_tx, nothing_waiting, no_exit", "400 or 409", "A refund or exit names no vault payment to its escrow, nothing waits there, or its router has no exit."],
  ["check_failed", 503, "The relay could not read the chain for a check. Nothing was sent. Try again shortly."],
  ["screened", 403, "A cash out to a sanctioned address. The relay says nothing more."],
  ["asset_policy", 403, "On Tempo, the token issuer's policy blocks this cash out."],
  ["AlreadySpent", 409, "The note was already spent."],
  ["UnknownRoot", 409, "The proof was made against a vault state the pool no longer knows. Resync and prove again."],
  ["not_seen", 409, "A payment message for a payment that is not in the vault yet."],
  ["in_flight", 409, "The same proof is already being relayed. Wait for that send to finish instead of retrying."],
  ["vault_recipient", 400, "A cash out to the vault or the memo board itself. Pick a wallet address instead."],
  ["InvalidProof, InsufficientPoolBalance, ...", 422, "The dry run against the pool reverted, with the pool's own reason. Nothing was sent."],
  ["relay_off, relay_empty", 503, "The relay is not set up, or out of gas, on this network."],
  ["spend_cap", 429, "The relay reached its hourly limit on this network, or your account reached its share of it. Nothing was sent. Try again later."],
  ["memo_busy", 429, "The relay's hourly budget for payment messages on this network is used up. Nothing was sent. Try later, or post the message from your own wallet."],
  ["gas_most", 422, "This send costs more gas than the relay pays for its kind. Nothing was sent."],
  ["gas_high", 503, `Gas on this chain is over the relay's ceiling (Ethereum mainnet: ${DEFAULT_MAX_GAS_GWEI[1]} gwei). Nothing was sent. Try again shortly, or submit the call yourself.`],
  ["rpc", 502, "The network did not answer. Try again."],
  ["bad_tx, tx_not_found, tx_failed, not_a_deposit, too_old", "400 to 422", "Deposit attribution: the hash is malformed, not found, failed, not a deposit into Gloam's vault, or older than 24 hours."],
  ["already_attributed", 409, "That transaction is already counted to a partner."],
  ["bad_code, code_not_live", "400 or 404", "A payment request's partnerCode: not a link code, or one that is revoked, expired or not yours."],
  ["invalid_proof", 400, "Not a Gloam proof, or a damaged one."],
  ["bad_tag, unknown_network, unknown_asset, bad_amount", 400, "Payment request fields."],
  ["no_live_pool, unknown_network", 404, "No live vault on that network, or an unknown network in the path."],
  ["unavailable", 503, "Reading the vault took too long. Try again shortly."],
  ["keys_unconfigured, storage_unavailable", 503, "The server is missing its key pepper or its store."],
  ["internal", 500, "Our fault. The requestId helps us find it."],
];

/** What a 100 USDG note has left for the swap after the vault's cash-out fee, for the sample quote. */
const QUOTE_AVAILABLE = 100_000_000 - (100_000_000 * CASH_OUT_FEE_BPS) / 10_000;

const ENDPOINTS: [string, string][] = [
  ["GET /api/v1", "The list of endpoints. The only call that needs no key"],
  ["GET /api/v1/me", "Your account and key, to test a key"],
  ["POST /api/v1/relay", "Send a payment, cash out, swap or message, counted to you. GET says where the relay can send now"],
  ["POST /api/v1/deposits", "Count a deposit from the user's own wallet"],
  ["GET /api/v1/swaps", "Where private swaps run, with routers and tokens"],
  ["POST /api/v1/swaps/quote", "Price a private swap"],
  ["POST /api/v1/payment-requests", "Make a payment link"],
  ["POST /api/v1/proofs/verify", "Check a proof"],
  ["GET /api/v1/activity", "Your volume, counts and fees"],
  ["GET /api/v1/vaults", "Vault addresses, assets and tree state, for one network or all"],
  ["GET /api/v1/vaults/{network}/leaves", "Every commitment in a vault, in order"],
  ["GET /api/v1/stats", "The public figures on /transparency"],
];

export default function DocsPartnersPage() {
  return (
    <DocsLayout
      title="Partner API"
      lede="Add private payments to your app with an API key, or send people to Gloam with a link that carries your code. Set your own fee, and see what you bring in. For apps, wallets and marketplaces."
      quickLinks={[
        { href: "/partners/dashboard", label: "Open the portal" },
        { href: "#relay", label: "Relay a payment" },
        { href: "#link-codes", label: "Link codes" },
        { href: "#interface-fee", label: "Your fee" },
      ]}
    >
      <h2>Start</h2>
      <p>There are two ways to work with us. You can use both.</p>
      <ul>
        <li>
          <strong>With a link, no code.</strong> Make a <a href="#link-codes">link code</a> in the portal and put it in a
          pay link or a <a href="#swap-link">swap link</a>. People finish in the Gloam app.
        </li>
        <li>
          <strong>With an API key.</strong> Your users prove each payment in your app with the{" "}
          <Link href="/docs/sdk">SDK</Link>, and your server sends it through Gloam&apos;s relay with your key. They keep
          their own keys and money.
        </li>
      </ul>
      <p>
        Sign in at <Link href="/partners/dashboard">/partners/dashboard</Link> with your wallet. Signing in costs nothing
        and moves no money. A key is shown once, and you can rename, rotate or revoke it. The portal shows your volume and
        fees, and marks where each payment came from: API key, link, or matched on chain.
      </p>

      <h2 id="interface-fee">Your fee</h2>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Payment</th>
              <th>Your fee</th>
              <th>Range</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Private payment</td>
              <td>Flat, since the amount is hidden, from us too. Dollar stablecoins only</td>
              <td>$0.00 to $1.00</td>
            </tr>
            <tr>
              <td>Cash out or deposit</td>
              <td>A share of the public amount</td>
              <td>0% to 1%</td>
            </tr>
            <tr>
              <td>Private swap</td>
              <td>None for now. Swaps are still counted to you</td>
              <td>No setting</td>
            </tr>
          </tbody>
        </table>
      </div>
      <ul>
        <li>
          <strong>Your user pays it on top,</strong> as one extra private payment to your Gloam address on that network, in
          the same token. It shows under Receive in your Gloam app. Set that address in the portal.
        </li>
        <li>
          <strong>They see it first.</strong> The review step shows &quot;Partner fee to {"<your name>"}: amount&quot;. Only
          a partner whose name Gloam approved can add one.
        </li>
        <li>
          <strong>The app enforces it, not the vault.</strong> Gloam adds it on flows from your links. With an API key,{" "}
          <a href="#fee-api">your app adds it</a>. Someone who builds their own proofs can leave it out.
        </li>
        <li>
          <strong>It counts once it lands,</strong> with the amount the app reported, since the chain hides it.
        </li>
        <li>
          <strong>Gloam&apos;s own fee is separate:</strong> {CASH_OUT_FEE_PERCENT} on a mainnet cash out, kept by the
          vault.
        </li>
      </ul>

      <h2 id="swap-link">Trade privately with one link</h2>
      <p>
        A trading app can add a &quot;Trade privately with Gloam&quot; button that
        opens the Swap tab with the swap filled in. It works like a payment
        request link: it only fills in the form. Nothing swaps on its own. The
        person checks the live quote and taps Swap privately. No API key is
        needed.
      </p>
      <pre>
        <code>{`https://gloam.trade/app/vault?tab=swap#from=<token>&to=<token>&amount=<amount>&chain=<network>&p=<your link code>`}</code>
      </pre>
      <ul>
        <li>
          <code>from</code>: the token to pay with, by symbol or address on that
          network. <code>to</code>: the token to get, the same way.
        </li>
        <li>
          <code>amount</code>: optional, in whole tokens of <code>from</code>{" "}
          (<code>100</code> is 100 USDG), not base units.
        </li>
        <li>
          <code>chain</code>: the same network keys as a payment request link.
          Private swaps run on{" "}
          {SWAP_NETWORKS.map((k, i) => (
            <span key={k}>
              {i > 0 ? (i === SWAP_NETWORKS.length - 1 ? " and " : ", ") : ""}
              <code>{k}</code>
            </span>
          ))}{" "}
          now. A network without private swaps fills in nothing.
        </li>
        <li>
          <code>p</code>: your <Link href="#link-codes">link code</Link>. With a
          live one, the person sees &quot;From Motion&quot; with the name from your
          Gloam account, and the swap counts to you once it lands.
        </li>
        <li>
          <code>ref</code>: optional, a name for a link with no code, shown as
          what the link says. It counts for nothing. Up to {SWAP_REF_MAX}{" "}
          characters and {SWAP_REF_WORDS} words: letters, digits, spaces and{" "}
          <code>. &amp; &apos; _ -</code>. A web address, markup or a name with
          Gloam in it is left out.
        </li>
      </ul>
      <p>
        Only tokens the swap router lists on that network can be swapped. They
        are in <Link href="/docs/private-swaps#pairs">what you can swap</Link>,
        and <code>GET /api/v1/swaps</code> lists them by address. Any other
        token is left out, and the person is told why.
      </p>
      <p>
        For example, Motion sending someone to buy TSLA with 100 USDG on
        Robinhood Chain:
      </p>
      <pre>
        <code>{`https://gloam.trade/app/vault?tab=swap#from=USDG&to=TSLA&amount=100&chain=robinhood-mainnet&p=<Motion's link code>

# the same with addresses
https://gloam.trade/app/vault?tab=swap#from=0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168&to=0x322F0929c4625eD5bAd873c95208D54E1c003b2d&amount=100&chain=robinhood-mainnet&p=<Motion's link code>`}</code>
      </pre>
      <p>
        The person sees &quot;From Motion&quot; and &quot;Swap 100 USDG for
        TSLA&quot; above the swap, with the live quote and every check the Swap
        tab makes: price impact, the vault&apos;s limits and the relay. If they
        are not signed in, they sign in and the swap stays filled in. With no
        private USDG, or too little, it offers Add USDG privately and Bring money
        over, and keeps the swap ready in that tab while they do.
      </p>
      <p>
        A swap hides who swapped, not the tokens or the amounts. The Gloam relay
        sends it, so the person&apos;s wallet never shows, while the two tokens
        and the two amounts are public, like any trade on that DEX. Keep the
        fields after the <code>#</code>: browsers never send that part to a
        server.
      </p>

      <h2 id="link-codes">Link codes: count what your links bring in</h2>
      <p>
        A link code is 20 random letters and digits tied to your account. Put it after the <code>#</code> as{" "}
        <code>p=&lt;code&gt;</code>, in a <a href="#swap-link">swap link</a> or a <a href="#requests">pay link</a>. One
        code can go in every link. A name in a link (<code>name</code>, <code>ref</code>) is only what its maker typed, so it
        never counts.
      </p>
      <ul>
        <li>
          <strong>Your name.</strong> Once Gloam approves it, people see &quot;From Motion&quot; with a partner mark. Until
          then links show no name and still count. Names use letters A to Z, digits and spaces, up to 32 characters and 4
          words. To ask, message <a href={X_URL}>{X_HANDLE} on X</a> from your project&apos;s account.
        </li>
        <li>
          <strong>Revoke a code</strong> any time. Its links still open, and what they counted stays.
        </li>
        <li>
          <strong>What counts.</strong> A private payment or cash out from a pay link, or a private swap from a swap link,
          read from the chain. Each transaction counts once, for one partner, within seven days of landing. A payment sent
          from several of the payer&apos;s balances counts as one.
        </li>
        <li>
          <strong>What you see.</strong> Cash outs, deposits and swaps one by one, since they are public anyway. Private
          payments only as a count per finished day, so a payment can&apos;t be tied to an invoice or a moment.
        </li>
        <li>
          <strong>What we keep.</strong> The transaction&apos;s public facts and your account. Never the payer&apos;s
          wallet or IP, or the address a cash out paid.
        </li>
      </ul>

      <h3 id="link-rules">How a payment is tied to a code</h3>
      <p>
        <strong>Sent through Gloam&apos;s relay,</strong> the default. Just before it sends, the relay ties your code to that
        exact payment. It counts to the first code tied before its block. A copy of a payment that already landed ties
        nothing.
      </p>
      <p>
        <strong>Sent from the payer&apos;s own wallet.</strong> The app registers the payment with your code before the
        wallet is asked. It counts only if that came before the second its block began. If two codes register the same
        payment, it counts for neither. A registration that matches nothing is gone after an hour.
      </p>
      <p>
        <strong>On chains with public pending transactions,</strong> Ethereum and Base
        {ELYSIUM ? ", and for now Elysium" : ""}
        {BNB && PUBLIC_MEMPOOL_CHAINS.includes(BNB.chainId) ? ", and BNB Chain" : ""}, only payments through the relay
        count, by their transaction hash.
      </p>
      <p>
        <strong>The limits.</strong> A code is not a secret, so anyone can pay through it, you included. Gloam can&apos;t see
        which link a person opened. A payment that failed on chain can be sent again by anyone who holds its proof: it counts
        to the first code tied to it, or on the chains above to whoever sent it again. Now and then a count is lost, when the
        relay stops right after sending.
      </p>
      <p>
        The Gloam app makes these counts, not you. Its endpoints, <code>POST /api/partners/register</code> and{" "}
        <code>POST /api/partners/attribute</code>, take only requests from gloam.trade.
      </p>

      <h3 id="fee-split-grade">Which figures could carry a fee split</h3>
      <p>
        <strong>Fee-split grade,</strong> because your side is proven: API-key counts, link counts the relay tied, and
        matched-on-chain counts. <strong>Attribution grade:</strong> link counts from the payer&apos;s own wallet, because
        the payer&apos;s app chooses the code. The portal and the CSV mark which is which. Testnet is counted apart and never
        valued in dollars.
      </p>

      <h2 id="matched-on-chain">Matched on chain: past cash outs</h2>
      <p>
        We can count cash outs from before your links. Send us your receiving addresses per mainnet, and prove each one by
        signing a short message (EIP-191) we give you. Gloam then reads every vault&apos;s cash outs since it was deployed and
        counts the ones that paid you, even through another partner&apos;s link. One sent with an API key stays with that
        key&apos;s partner. We keep only your addresses and signatures.
      </p>
      <p>Past private payments and swaps can&apos;t be matched. The chain does not show who they went to.</p>

      <h2 id="api">API basics</h2>
      <pre>
        <code>{`curl https://gloam.trade/api/v1/me \\
  -H "Authorization: Bearer $GLOAM_API_KEY"`}</code>
      </pre>
      <ul>
        <li>
          <strong>Keys.</strong> <code>gloam_live_</code> works on mainnets, <code>gloam_test_</code> on testnets. Keep it on
          your server: the API sends no CORS headers.
        </li>
        <li>
          <strong>Limits.</strong> 300 requests a minute per key, shown in <code>X-RateLimit-Limit</code>,{" "}
          <code>X-RateLimit-Remaining</code> and <code>X-RateLimit-Reset</code>. A 429 adds <code>Retry-After</code>. The
          relay also caps the gas it pays per hour, and one account may use a share of it. Until Gloam approves your account,
          the IP you call from counts too.
        </li>
        <li>
          <strong>Payment messages</strong> share a small hourly budget with other partners, 60 an hour on Ethereum, until we
          approve your account. Ask us when you need more.
        </li>
        <li>
          <strong>Accounts.</strong> One IP can make three new partner accounts a day.
        </li>
      </ul>
      <p>
        Every answer uses the same envelope. Quote the <code>requestId</code> when you ask us about a call.
      </p>
      <pre>
        <code>{`{ "v": 1, "ok": true, "data": { ... }, "requestId": "req_5e0c2a91d4b7f310" }

{ "v": 1, "ok": false,
  "error": { "code": "invalid_key", "message": "This API key is not valid. It may have been revoked or rotated." },
  "requestId": "req_9b3f..." }`}</code>
      </pre>

      <h3 id="endpoints">Endpoints</h3>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Call</th>
              <th>Does</th>
            </tr>
          </thead>
          <tbody>
            {ENDPOINTS.map(([call, does]) => (
              <tr key={call}>
                <td>
                  <code>{call}</code>
                </td>
                <td>{does}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 id="client">With the SDK</h3>
      <p>
        <code>GloamApiClient</code> wraps every endpoint and throws <code>GloamApiError</code> with the code, status and
        request id.
      </p>
      <pre>
        <code>{`import { GloamApiClient, settleGloamPayment, buildSwapIntent, sendSwap } from "@gloamtrade/sdk";

const gloam = new GloamApiClient({ apiKey: process.env.GLOAM_API_KEY! });

await gloam.me();                                   // test the key
const { hash, attribution } = await gloam.relay(sendIntent);
await gloam.attributeDeposit({ chainId: 4663, txHash });
const report = await gloam.verifyProof(proofText);
const { url } = await gloam.paymentRequest({ to, asset: "USDG", amount: "25" });

// x402 sellers: sweep received payments through the relay with your key
await settleGloamPayment({ ...params, submit: gloam.submitter() });

// private swaps: quote, prove locally, keep the recovery record, send with your key
const quote = await gloam.swapQuote({ chainId: 4663, assetIn, assetOut, amountIn });
const intent = await buildSwapIntent({ client, chainId: 4663, note, path, assetOut, shieldProver, unshieldProver });
await sendSwap({ intent, client, save: keepRecord, submit: gloam.swapSubmitter() });`}</code>
      </pre>

      <h2 id="relay">Relay a payment</h2>
      <p>
        <code>POST /api/v1/relay</code> checks, dry-runs and sends a proven payment, then counts it to you. The proof fixes
        the amount and the recipient, so the relay can only send it or refuse it.
      </p>
      <pre>
        <code>{`# a private payment
curl https://gloam.trade/api/v1/relay \\
  -H "Authorization: Bearer $GLOAM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "chainId": 4663,
    "action": "transfer",
    "proof": "0x...", "root": "0x...", "nullifier": "0x...",
    "commitments": ["0x...", "0x..."]
  }'

# a cash out
  -d '{ "chainId": 4217, "action": "unshield", "proof": "0x...", "root": "0x...",
        "nullifier": "0x...", "asset": "0x20c0...", "to": "0xRecipient", "amount": "250000000" }'

# a payment message: sent, not counted
  -d '{ "chainId": 46630, "action": "memo", "paymentCommitment": "0x...", "memo": "0x..." }'

# data
{ "hash": "0x9c1e...", "chainId": 4663, "network": "robinhood-mainnet", "action": "transfer",
  "attribution": { "recorded": true, "kind": "private_payment", "activity": { ... } },
  "partnerFee": null, "charged": false }`}</code>
      </pre>
      <p>
        The hash comes back as soon as the transaction is sent, so wait for the receipt yourself. If a payment was sent but
        not counted, <code>attribution.recorded</code> is false with a reason. <code>charged</code> is always false: Gloam
        itself adds no partner fee.
      </p>

      <h3 id="fee-api">Charging your fee with your API key</h3>
      <p>
        Before the payment or cash out, build one private payment of the fee from the user&apos;s note to your Gloam address
        (<code>buildPrivateSendIntent</code>), show it to the user, and relay it with <code>partnerFee</code>. Then send the
        main payment from the change note. For a deposit, send the fee right after it. A flat fee must match your setting
        exactly, and you need an approved name and an address on that network.
      </p>
      <pre>
        <code>{`  -d '{
    "chainId": 4663, "action": "transfer",
    "proof": "0x...", "root": "0x...", "nullifier": "0x...", "commitments": ["0x...", "0x..."],
    "partnerFee": { "kind": "cash_out", "asset": "0x5fc5...", "amount": "2500000" }
  }'

# "partnerFee": { "kind": "cash_out", "amount": "2500000", "status": "counted_once_landed", "reported": true }`}</code>
      </pre>

      <h3 id="deposits">Count a deposit</h3>
      <p>
        A deposit comes from the user&apos;s own wallet, so your app reports it. It must be a successful deposit into a Gloam
        vault, at most 24 hours old and not counted to anyone yet. It adds to your volume, not to your fees.
      </p>
      <pre>
        <code>{`curl https://gloam.trade/api/v1/deposits \\
  -H "Authorization: Bearer $GLOAM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "chainId": 4663, "txHash": "0x..." }'`}</code>
      </pre>

      <h2 id="swaps">Private swaps</h2>
      <p>
        A <Link href="/docs/private-swaps">private swap</Link> hides who swapped, not the tokens or the amounts.{" "}
        {swapsPausedForMove() ? (
          <>
            Swaps are paused while balances move to the post-quantum vaults. Once they are back,{" "}
            <code>GET /api/v1/swaps</code> lists where they run.
          </>
        ) : (
          <>
            <code>GET /api/v1/swaps</code> lists the networks, routers and tokens.
          </>
        )}{" "}
        The SDK builds the whole call. <strong>Keep both new notes before you send:</strong> if the swap can&apos;t land, the
        refund note is how the money comes back.
      </p>
      <pre>
        <code>{`# a private swap: counted to you with its input token and amount, no partner fee
curl https://gloam.trade/api/v1/relay \\
  -H "Authorization: Bearer $GLOAM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{
    "chainId": 4663,
    "action": "swap",
    "router": "0x...",
    "spend":   { "proof": "0x...", "root": "0x...", "nullifier": "0x...", "asset": "0x...", "amount": "100000000" },
    "deposit": { "proof": "0x...", "commitment": "0x...", "asset": "0x...", "amount": "..." },
    "refund":  { "proof": "0x...", "commitment": "0x...", "asset": "0x...", "amount": "..." },
    "route": [ { "currency0": "0x...", "currency1": "0x...", "fee": 500, "tickSpacing": 10, "hooks": "0x..." } ],
    "exitKey": "0x...", "deadline": "1793000000"
  }'

# a refund: the same call, with the refund note's proof and the transaction
# that paid the escrow; relayed, not counted
  -d '{ "chainId": 4663, "action": "swap", ..., "unshieldTx": "0x..." }'

# an exit (newest routers): the escrow's money to the address the exit key signed for; relayed, not counted
  -d '{ "chainId": 4663, "action": "swapExit", "router": "0x...", "asset": "0x...",
        "key": { "nullifier": "0x...", "amountIn": "...", "outCommitment": "0x...", "assetOut": "0x...",
                 "amountOut": "...", "refundCommitment": "0x...", "refundAmount": "...",
                 "routeHash": "0x...", "exitKey": "0x...", "deadline": "..." },
        "to": "0xYourWallet", "signature": "0x...", "unshieldTx": "0x..." }'`}</code>
      </pre>
      <p>
        A swap counts to you with its input token and amount. A refund or an exit is sent but not counted.
        {!swapsPausedForMove() && pqSwapsLiveAnywhere() &&
          " On a post-quantum vault the proof is about 150 KB, so the relay first writes part of the call on chain, in transactions that move no money."}
      </p>

      <h3 id="swap-quote">Quote a swap</h3>
      <p>
        <code>amountIn</code> is the whole note the swap spends, in base units. The limit is 20 quotes a minute per account,
        and per IP. For more, the SDK&apos;s <code>quoteSwap</code> prices the same way from your own RPC.
      </p>
      <pre>
        <code>{`curl https://gloam.trade/api/v1/swaps/quote \\
  -H "Authorization: Bearer $GLOAM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "network": "robinhood-mainnet", "assetIn": "0x5fc5...d168", "assetOut": "0x0000000000000000000000000000000000000000", "amountIn": "100000000" }'

{
  "v": 1, "ok": true,
  "data": {
    "network": "robinhood-mainnet", "chainId": 4663,
    "router": "0x...", "routerVersion": 2, "venue": "v4",
    "assetIn": "0x5fc5...d168", "assetOut": "0x0000...0000",
    "amountIn": "100000000", "feeBps": ${CASH_OUT_FEE_BPS},
    "available": "${QUOTE_AVAILABLE}", "amountOut": "...", "cost": "...", "leftover": "...",
    "route": [ { ... } ], "hops": 1, "impactBps": 3, "pegBps": null,
    "warnings": [],
    "stop": null,
    "limits": { "maxIn": "...", "outRoom": "..." },
    "relay": { "enabled": true, "gasHigh": false }, "floorUsd": null,
    "stops": { "maxImpactBps": 200, "maxPegGapBps": 200 },
    "valueChecked": false,
    "deadlineSeconds": 1800, "quotedAt": 1793000000000, "ttlMs": 15000,
    "public": "A private swap hides who swapped. The tokens and the amounts are public, like any trade on the DEX it goes through."
  },
  "requestId": "req_..."
}`}</code>
      </pre>
      <p>
        <code>stop</code> is the first thing that would keep the swap from going, or null:
      </p>
      <ul>
        <li>
          <code>too_thin</code>, <code>over_room</code>: too big. <code>fitsIn</code> is about the most that would pass.
        </li>
        <li>
          <code>refund_wont_fit</code>: split the note first. <code>maxIn</code> is the most one swap can spend.
        </li>
        <li>
          <code>swap_small</code>: under the relay&apos;s floor where gas is dear, <code>floorUsd</code>.
        </li>
        <li>
          <code>no_route</code>, <code>too_small</code>, <code>off_peg</code>, <code>no_fill</code>,{" "}
          <code>price_moving</code>, <code>impact_unknown</code>, <code>vault_closed</code>, <code>relay_off</code>,{" "}
          <code>gas_high</code>, or a chain read that failed.
        </li>
      </ul>
      <p>
        By default it stops at a price impact over 2% (<code>maxImpactBps</code> changes it) and when two dollar stablecoins
        are more than 2% apart. Pass <code>&quot;via&quot;: &quot;wallet&quot;</code> for a swap you send yourself. It does not
        compare the price with the market: <code>valueChecked</code> is false.
      </p>

      <h2 id="requests">Payment request links</h2>
      <p>
        <code>POST /api/v1/payment-requests</code> makes a link that opens Pay in the Gloam app, filled in. It keeps nothing.
        The details sit after the <code>#</code>, so the payer&apos;s browser never sends them to a server.
      </p>
      <pre>
        <code>{`curl https://gloam.trade/api/v1/payment-requests \\
  -H "Authorization: Bearer $GLOAM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "to": "gloamr2.AbC...", "network": "robinhood-mainnet", "asset": "USDG",
        "amount": "1250", "note": "Invoice 042", "name": "Acme",
        "partnerCode": "<your link code>" }'

# or build it yourself, here to a wallet
https://gloam.trade/app/vault?tab=move&mode=pay#to=0x...&amount=25&asset=USDG&chain=robinhood-mainnet&name=Motion&p=<your link code>`}</code>
      </pre>

      <h2 id="proofs">Check a proof</h2>
      <p>
        <code>POST /api/v1/proofs/verify</code> checks any Gloam <Link href="/docs/proofs">proof</Link>, with the same checks
        as <Link href="/verify">/verify</Link>.
      </p>
      <pre>
        <code>{`curl https://gloam.trade/api/v1/proofs/verify \\
  -H "Authorization: Bearer $GLOAM_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{ "proof": "gloamfunds1:eyJ2IjoxLCJraW5kIjoi...", "expectVerifier": "Acme Bank" }'

# data: { "format": "gloamfunds1", "kind": "funds", "ok": true, "expired": false,
#   "checks": [ { "label": "The proof checks out", "state": "pass", ... }, ... ],
#   "claims": { "chainId": 4663, "asset": "0x5fc5...", "threshold": "1000000000", "nullifiers": [ "0x1c3f..." ], ... },
#   "network": { "chainId": 4663, "key": "robinhood-mainnet", "name": "Robinhood Chain", "testnet": false },
#   "unspent": true, "checkedAt": "2026-12-01T18:00:00.000Z", "final": false,
#   "finality": "Not a hold. The holder can spend these funds right after this check." }`}</code>
      </pre>
      <ul>
        <li>
          <strong><code>ok</code></strong> is true only when every check passes and the proof has not expired.
        </li>
        <li>
          <strong>Check <code>network.testnet</code>.</strong> A testnet proof passes every check with test funds.
        </li>
        <li>
          <strong>Send <code>expectVerifier</code></strong> with the name you asked the holder to use. A proof made for anyone
          else then fails.
        </li>
        <li>
          <strong><code>unspent</code></strong> says whether the notes behind a proof of funds were unspent at{" "}
          <code>checkedAt</code>. It is null for an exact balance or a payment. Compare <code>claims.nullifiers</code> to see
          when the same notes back two proofs.
        </li>
        <li>
          <strong><code>final</code> is always false.</strong> A proof is{" "}
          <Link href="/docs/proofs#snapshot">a snapshot</Link>, never settlement. Until the payee secures a payment, the sender
          can still move it back.
        </li>
      </ul>

      <h2 id="volume">Your volume and fees</h2>
      <p>
        <code>GET /api/v1/activity?limit=50</code> returns what the portal shows. <code>feesCharged</code> is what you charged
        by token, as reported. <code>commissionUsd</code> and <code>feeUsd</code> are what your setting puts on a payment, not
        proof it was paid. Dollar stablecoins count as $1 and ETH at its price then; EURC and stock tokens are counted but not
        valued.
      </p>
      <pre>
        <code>{`{
  "totals": { "privatePayments": 128, "cashOuts": 9, "deposits": 4, "privateSwaps": 3,
              "publicVolumeUsd": 5210.5, "swapVolumeUsd": 300, "commissionUsd": 19.43, "unpriced": 0 },
  "byNetwork": { ... }, "byAsset": [ ... ], "daily": [ ... ], "recent": [ ... ],
  "fees": { "privatePaymentCents": 5, "cashoutBps": 25, "depositBps": 0 },
  "feesCharged": { "reported": true, "count": 14, "usd": 3.45, "byToken": [ ... ] },
  "charged": false
}`}</code>
      </pre>
      <p id="transactions-csv">
        <strong>Transactions CSV.</strong> Under Reports in the portal: one row per transaction the relay sent with your keys,
        for a month or a range of days (UTC), with its hash, vault, action, token, amount, the vault&apos;s fee and status. A
        payment&apos;s token and amount stay private. Match it to your records by hash. A row that says Pending had no receipt
        yet, so download it again later.
      </p>

      <h2 id="vaults">Vaults and the leaf list</h2>
      <p>
        <code>GET /api/v1/vaults</code>, or one network such as <code>/vaults/tempo-mainnet</code>, gives the vault&apos;s
        address, its tokens, whether the relay is up, and the tree&apos;s size, root and room left.{" "}
        <code>/vaults/&#123;network&#125;/leaves</code> lists every commitment in order, so you can rebuild the tree. Check your
        root with the vault&apos;s <code>isKnownRoot</code> before you prove against it. The SDK&apos;s <code>syncTree</code>{" "}
        does the same from the chain.
      </p>

      <h2 id="solana">On Solana</h2>
      <p>
        Pass your key as <code>apiKey</code> when you open the account with <code>@gloamtrade/sdk/solana</code>, and what it
        does counts to you.
      </p>
      <pre>
        <code>{`import { openSolanaAccount, paySolanaPrivately } from "@gloamtrade/sdk/solana";

const account = await openSolanaAccount({ wallet, apiKey: process.env.GLOAM_API_KEY });
const sent = await paySolanaPrivately(account, { to, asset: "USDC", amount: 1_000_000n });
sent.attribution; // "on_landing": counted once it lands`}</code>
      </pre>
      <ul>
        <li>
          A payment is counted with nothing about it. A cash out is counted with its asset and amount. Opening an account
          counts as nothing.
        </li>
        <li>
          The SDK reports a deposit for you. To report one yourself, use <code>POST /api/v1/deposits</code> with{" "}
          <code>&quot;chainId&quot;: 792703809</code>, within 24 hours.
        </li>
        <li>
          Use a <code>gloam_live_</code> key. A bad key is refused before anything is sent.
        </li>
        <li>
          Without the SDK, send the same <code>Authorization</code> header to <code>POST /api/solana/relay</code>.
        </li>
        <li>No partner fee is added on Solana yet, and a cash out through the SDK pays Gloam no fee.</li>
      </ul>

      <h2 id="recorded">What we record</h2>
      <ul>
        <li>
          <strong>Per payment:</strong> network, kind, transaction hash, time, where it came from, the key that sent it, and
          the fee your setting gave it.
        </li>
        <li>
          <strong>For deposits, cash outs and swaps:</strong> also the token, the amount and the vault&apos;s fee, which are
          public.
        </li>
        <li>
          <strong>Your profile:</strong> your app&apos;s name, website, X handle and logo.
        </li>
        <li>
          <strong>Never:</strong> notes, secrets, balances, private amounts, who received a private payment, a payer&apos;s
          wallet or IP, or the address a cash out paid. Of your API key we keep only a keyed fingerprint.
        </li>
      </ul>

      <h2 id="errors">Error codes</h2>
      <div className="overflow-x-auto">
        <table>
          <thead>
            <tr>
              <th>Code</th>
              <th>Status</th>
              <th>Meaning</th>
            </tr>
          </thead>
          <tbody>
            {ERRORS.map(([code, status, meaning]) => (
              <tr key={code}>
                <td>
                  <code>{code}</code>
                </td>
                <td>{status}</td>
                <td>{meaning}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </DocsLayout>
  );
}
