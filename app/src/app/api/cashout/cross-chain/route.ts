import { NextResponse } from "next/server";
import { isAddress } from "viem";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import { getNetwork, isNetworkKey } from "@/lib/networks";
import {
  SOLANA_RELAY_ID,
  crossChainAmountProblem,
  crossChainContractProblem,
  crossChainDestination,
  crossChainRelayBody,
  crossChainSource,
  readCrossChainQuote,
  strictNotOffered,
  validCrossChainRecipient,
  validSolanaRefund,
  type CrossChainAsk,
} from "@/lib/cashOutCrossChain";
import { noteRelayQuote } from "@/lib/relayLedger";
import { fetchRelayQuote, relayAmountRefusal, relayChainOff, relayError, type RelayQuoteAnswer } from "@/lib/relayQuote";
import { screenAddresses, screenOtherChainAddresses } from "@/lib/screeningServer";
import { SCREEN_BLOCKED_MESSAGE } from "@/lib/screening";
import { SOLANA_WALLET_CHECK_MESSAGE, checkSolanaWallet } from "@/lib/solanaRecipient";
import { SOLANA_NAME, SOLANA_RINGS_ENABLED } from "@/lib/solanaRings/config";
import { solanaRpc } from "@/lib/solanaRings/partnerAttribution";
import { heliusRpcUrl } from "@/lib/solanaRings/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Quotes per IP per minute. Each one makes a fresh strict Relay order. */
const RATE_LIMIT = 12;
/** What a cash out from a private account on Solana sends as `network`: not a vault's network key (lib/networks). */
const FROM_SOLANA = "solana-mainnet";

function fail(status: number, message: string, headers?: HeadersInit) {
  return NextResponse.json({ ok: false, error: { message } }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

/**
 * A price and a one-time Relay deposit address for a cash out to another
 * chain (lib/cashOutCrossChain): { network, asset, amount, destination, recipient, refundTo }.
 *
 * `amount` is what the vault will pay the deposit address, in the asset's raw
 * units: the cash out less the vault's fee. The browser then proves the cash
 * out to that address. Relay's answer is refused unless its order pays in
 * exactly that amount of that asset, delivers to `recipient` and refunds to
 * `refundTo` on the vault's chain. Nothing here holds money or a secret.
 *
 * With `network: "solana-mainnet"` the money leaves a private account on Solana
 * instead of a vault: `asset` is the mint, `amount` what the withdrawal to the
 * deposit address pays (the cash out less Gloam's fee), and `refundTo` that
 * account's own Solana address.
 */
export async function POST(req: Request) {
  const rate = await hitRateLimit(clientIp(req), "xchain-cashout-quote", RATE_LIMIT);
  if (!rate.allowed) return fail(429, "Too many tries. Wait a minute.", { "Retry-After": String(rate.retryAfterSec) });

  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    return fail(400, "Send the details as JSON.");
  }
  // `null`, a number or an array is valid JSON but not the details
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fail(400, "Send the details as JSON.");
  const body = parsed as Record<string, unknown>;

  const fromSolana = body.network === FROM_SOLANA && SOLANA_RINGS_ENABLED;
  if (!fromSolana && (typeof body.network !== "string" || !isNetworkKey(body.network))) return fail(400, "Pick a Gloam network.");
  const network = fromSolana ? null : getNetwork(body.network as Parameters<typeof getNetwork>[0]);
  if (network && (network.chain.testnet || !network.pool)) return fail(400, "Cashing out to another chain works on mainnet only.");
  const from = network ? { chainId: network.chainId, label: network.label } : { chainId: SOLANA_RELAY_ID, label: SOLANA_NAME };
  const asset = typeof body.asset === "string" && (fromSolana || isAddress(body.asset)) ? body.asset : "";
  const source = asset ? crossChainSource(from.chainId, asset) : null;
  if (!source) return fail(400, `This can't be cashed out to another chain from ${from.label} yet.`);

  const destination = crossChainDestination(body.destination);
  if (!destination || destination.chainId === from.chainId) return fail(400, "Pick where the money should land.");

  const recipient = typeof body.recipient === "string" ? body.recipient.trim() : "";
  if (!validCrossChainRecipient(destination, recipient)) {
    // One of Gloam's own contracts there (or a token it lists): say so, as a cash out on the vault's own chain does.
    const contract = crossChainContractProblem(destination, recipient);
    return fail(400, contract ?? (destination.kind === "svm" ? "Paste the Solana wallet's own address to receive it." : `Paste a 0x address to receive it on ${destination.chain}.`));
  }
  const refundTo = typeof body.refundTo === "string" ? body.refundTo.trim() : "";
  if (fromSolana) {
    if (!validSolanaRefund(refundTo, asset)) return fail(400, "Open your private account on Solana, so a failed transfer can come back to you.");
  } else if (!isAddress(refundTo) || /^0x0{40}$/i.test(refundTo)) return fail(400, "Connect a wallet, so a failed transfer can come back to you.");

  const amountText = typeof body.amount === "string" ? body.amount : "";
  if (!/^\d{1,40}$/.test(amountText)) return fail(400, "Enter an amount.");
  const amount = BigInt(amountText);
  const amountProblem = crossChainAmountProblem(amount, source.decimals);
  if (amountProblem) return fail(400, amountProblem);

  // The wallet that receives on the other chain, and the one a refund goes to.
  // A Solana address is screened as one (screenAddresses reads 0x addresses only).
  const onSolana = [...(destination.kind === "svm" ? [recipient] : []), ...(fromSolana ? [refundTo] : [])];
  const [screen, solOk] = await Promise.all([
    screenAddresses([recipient, refundTo], network ? { chainId: network.chainId, asset, flow: "cashout" } : undefined),
    onSolana.length ? screenOtherChainAddresses(onSolana) : Promise.resolve(true),
  ]);
  if (!screen.allowed) return fail(403, screen.message ?? SCREEN_BLOCKED_MESSAGE);
  if (!solOk) return fail(403, SCREEN_BLOCKED_MESSAGE);

  // A Solana token account (or a mint, or a program) given as the wallet: the money would land in a
  // token account no one can sign for. Read from Solana as a cash out from Starknet does; a node that
  // doesn't answer stops the quote too (fail closed), so nothing is signed until it can say.
  const rpc = onSolana.length ? solanaRpc(heliusRpcUrl("mainnet") ?? "https://api.mainnet-beta.solana.com") : null;
  if (rpc) {
    const seen = await checkSolanaWallet(onSolana[0]!, rpc);
    if (seen === "unavailable") return fail(502, SOLANA_WALLET_CHECK_MESSAGE.unavailable);
    if (seen === "not_a_wallet") return fail(400, SOLANA_WALLET_CHECK_MESSAGE.not_a_wallet);
  }

  // Relay's /quote/v3 takes no call without Gloam's key (lib/relayQuote).
  const apiKey = process.env.RELAY_API_KEY?.trim();
  if (!apiKey) return fail(503, "Cashing out to another chain isn't switched on right now.");

  const ask: CrossChainAsk = { sourceChainId: from.chainId, asset, amount, destination, recipient, refundTo };
  let answer: RelayQuoteAnswer;
  try {
    answer = await fetchRelayQuote(crossChainRelayBody(ask), apiKey);
    // Solana only: an open deposit address when Relay has no strict ones from there. A vault's cash out
    // stays strict, since its proof is made once for one address and one amount.
    if (fromSolana && !answer.ok && strictNotOffered(answer.data)) answer = await fetchRelayQuote(crossChainRelayBody(ask, { strict: false }), apiKey);
  } catch {
    return fail(502, "Couldn't reach the bridge. Try again.");
  }

  const data = answer.data;
  if (!answer.ok || !data) {
    console.warn("xchain_cashout_quote_refused", { status: answer.status, code: relayError(data).code });
    if (relayChainOff(data)) return fail(503, "Cashing out to another network is paused right now. You can still cash out on the same network.");
    return fail(502, relayAmountRefusal(data) ? "That amount is too small to send to another chain. Try a little more." : "The bridge couldn't make a route right now. Try again.");
  }
  const read = readCrossChainQuote(data, ask);
  if (!read.ok) {
    console.warn("xchain_cashout_quote_refused", read.reason);
    return fail(502, "The bridge couldn't make a route right now. Try again.");
  }
  // From Solana the money is a withdrawal to the deposit address as a wallet: one that is a token
  // account or a program there could never be read as Relay's again.
  if (rpc && fromSolana) {
    const seen = await checkSolanaWallet(read.quote.depositAddress, rpc);
    if (seen !== "wallet") {
      console.warn("xchain_cashout_quote_refused", `deposit address ${seen}`);
      return fail(502, "The bridge couldn't make a route right now. Try again.");
    }
  }
  // For /admin's count (lib/relayLedger), with no wallet.
  await noteRelayQuote(read.quote.requestId, read.quote.depositAddress);
  return NextResponse.json({ ok: true, data: read.quote }, { headers: { "Cache-Control": "no-store" } });
}
