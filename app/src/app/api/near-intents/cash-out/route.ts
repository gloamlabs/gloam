import { NextResponse } from "next/server";
import { isAddress } from "viem";
import { crossChainAmountProblem, nearCrossChainDestination, nearCrossChainQuote } from "@/lib/cashOutCrossChain";
import { cashOutTargetProblem } from "@/lib/cashOutTarget";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import { NEAR_OUT_ENABLED, nearAddressProblem, nearEvmProblem, nearVaultAsset, nearWindow, type NearAsk, type NearKind } from "@/lib/nearIntents";
import { askNearQuote, farSideProblem, nearBody, nearFail } from "@/lib/nearIntentsServer";
import { getNetwork, isNetworkKey } from "@/lib/networks";
import { SCREEN_BLOCKED_MESSAGE } from "@/lib/screening";
import { screenAddresses } from "@/lib/screeningServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Quotes per IP per minute. Each one makes a fresh 1Click deposit address. */
const RATE_LIMIT = 12;

/**
 * A price and a one-time deposit address for a cash out through NEAR Intents
 * (lib/nearIntents): { network, asset, amount, destination, recipient, refundTo },
 * the same body as Relay's /api/cashout/cross-chain.
 *
 * `amount` is what the vault will pay the deposit address, in raw units: the
 * cash out less the vault's fee. `refundTo` is the person's own wallet on the
 * vault's chain. The answer is refused unless 1Click repeats all of it
 * (readNearQuote), and the browser checks it against the proof's own call.
 */
export async function POST(req: Request) {
  if (!NEAR_OUT_ENABLED) return nearFail(404, "Cashing out this way isn't on here.");
  const rate = await hitRateLimit(clientIp(req), "near-out-quote", RATE_LIMIT);
  if (!rate.allowed) return nearFail(429, "Too many tries. Wait a minute.", { "Retry-After": String(rate.retryAfterSec) });
  const body = await nearBody(req);
  if (!body) return nearFail(400, "Send the details as JSON.");

  if (typeof body.network !== "string" || !isNetworkKey(body.network)) return nearFail(400, "Pick a Gloam network.");
  const network = getNetwork(body.network);
  if (network.chain.testnet || !network.pool) return nearFail(400, "Cashing out to another chain works on mainnet only.");
  const origin = typeof body.asset === "string" ? nearVaultAsset(network.chainId, body.asset) : null;
  if (!origin) return nearFail(400, `This can't be cashed out to another chain from ${network.label} yet.`);
  const found = nearCrossChainDestination(body.destination);
  if (!found) return nearFail(400, "Pick where the money should land.");
  const { coin, destination } = found;

  const recipient = typeof body.recipient === "string" ? body.recipient.trim() : "";
  const toProblem = nearAddressProblem(coin.kind as Exclude<NearKind, "evm">, recipient);
  if (toProblem) return nearFail(400, toProblem);
  const refundTo = typeof body.refundTo === "string" ? body.refundTo.trim() : "";
  if (nearEvmProblem(network.chainId, origin.chain, refundTo)) return nearFail(400, "Connect a wallet, so a failed transfer can come back to you.");

  const amountText = typeof body.amount === "string" ? body.amount : "";
  if (!/^\d{1,40}$/.test(amountText)) return nearFail(400, "Enter an amount.");
  const amount = BigInt(amountText);
  const amountProblem = crossChainAmountProblem(amount, origin.decimals);
  if (amountProblem) return nearFail(400, amountProblem);

  const [screen, far] = await Promise.all([
    screenAddresses([refundTo], { chainId: network.chainId, asset: origin.address, flow: "cashout" }),
    farSideProblem(coin.kind, recipient),
  ]);
  if (!screen.allowed) return nearFail(403, screen.message ?? SCREEN_BLOCKED_MESSAGE);
  if (far) return nearFail(far.status, far.message);

  const ask: NearAsk = { origin, destination: coin, amount, recipient, refundTo, deadline: Date.now() + nearWindow("evm").deadline, fee: null };
  const got = await askNearQuote(ask, "near-intents/cash-out");
  if (!got.ok) return nearFail(got.status, got.message);
  // The vault pays this address: never one of Gloam's own contracts or a token.
  if (!isAddress(got.quote.depositAddress) || cashOutTargetProblem(got.quote.depositAddress, network)) {
    console.warn("[near-intents/cash-out] 1Click's deposit address can't be paid from the vault");
    return nearFail(502, "The bridge couldn't make a route right now. Try again.");
  }
  return NextResponse.json({ ok: true, data: nearCrossChainQuote(got.quote, { origin, destination, recipient, refundTo }) }, { headers: { "Cache-Control": "no-store" } });
}
