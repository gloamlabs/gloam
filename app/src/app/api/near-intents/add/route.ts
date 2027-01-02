import { NextResponse } from "next/server";
import { BRIDGE_DESTINATIONS } from "@/lib/bridge";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import {
  NEAR_IN_ENABLED,
  nearAddressProblem,
  nearCoin,
  nearEvmProblem,
  nearFeeSetting,
  nearUnits,
  nearVaultAsset,
  nearWindow,
  type NearAsk,
  type NearInQuote,
  type NearKind,
} from "@/lib/nearIntents";
import { askNearQuote, farSideProblem, nearBody, nearFail } from "@/lib/nearIntentsServer";
import { getNetwork, isNetworkKey } from "@/lib/networks";
import { SCREEN_BLOCKED_MESSAGE } from "@/lib/screening";
import { screenAddresses } from "@/lib/screeningServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Quotes per IP per minute. Each one makes a fresh 1Click deposit address. */
const RATE_LIMIT = 12;

/**
 * A price and a one-time deposit address to bring money over through NEAR
 * Intents (lib/nearIntents): { network, coin, amount, recipient, refundTo }.
 *
 * `amount` is what is sent, typed in whole units of the coin. It lands as the
 * network's bridge stablecoin in `recipient`, the person's own wallet: never a
 * vault, which takes no plain transfer. `refundTo` is their address on the
 * chain the money leaves. Both ends are screened. Nothing here holds money.
 */
export async function POST(req: Request) {
  if (!NEAR_IN_ENABLED) return nearFail(404, "This way of adding money isn't on here.");
  const rate = await hitRateLimit(clientIp(req), "near-in-quote", RATE_LIMIT);
  if (!rate.allowed) return nearFail(429, "Too many tries. Wait a minute.", { "Retry-After": String(rate.retryAfterSec) });
  const body = await nearBody(req);
  if (!body) return nearFail(400, "Send the details as JSON.");

  if (typeof body.network !== "string" || !isNetworkKey(body.network)) return nearFail(400, "Pick a Gloam network.");
  const network = getNetwork(body.network);
  if (network.chain.testnet || !network.pool) return nearFail(400, "Bringing money over works on mainnet only.");
  const lands = BRIDGE_DESTINATIONS[network.family]?.token.address;
  const destination = lands ? nearVaultAsset(network.chainId, lands) : null;
  if (!destination) return nearFail(400, `This route doesn't reach ${network.label}.`);

  const coin = nearCoin(body.coin);
  if (!coin) return nearFail(400, "Pick what to send.");
  const amount = typeof body.amount === "string" ? nearUnits(body.amount.trim(), coin.decimals) : null;
  if (amount === null) return nearFail(400, `Enter an amount, with at most ${coin.decimals} decimals.`);

  const recipient = typeof body.recipient === "string" ? body.recipient.trim() : "";
  const toProblem = nearEvmProblem(network.chainId, destination.chain, recipient);
  if (toProblem) return nearFail(400, toProblem);
  const refundTo = typeof body.refundTo === "string" ? body.refundTo.trim() : "";
  const refundProblem = nearAddressProblem(coin.kind as Exclude<NearKind, "evm">, refundTo);
  if (refundProblem) return nearFail(400, refundProblem);

  const [screen, far] = await Promise.all([screenAddresses([recipient]), farSideProblem(coin.kind, refundTo)]);
  if (!screen.allowed) return nearFail(403, screen.message ?? SCREEN_BLOCKED_MESSAGE);
  if (far) return nearFail(far.status, far.message);

  const now = Date.now();
  const window = nearWindow(coin.kind);
  const ask: NearAsk = { origin: coin, destination, amount, recipient, refundTo, deadline: now + window.deadline, fee: nearFeeSetting(process.env) };
  const got = await askNearQuote(ask, "near-intents/add");
  if (!got.ok) return nearFail(got.status, got.message);
  const quote: NearInQuote = {
    ...got.quote,
    coin: coin.id,
    chainId: destination.chainId,
    chain: destination.chain,
    symbol: destination.symbol,
    decimals: destination.decimals,
    recipient,
    refundTo,
    sendBy: now + window.send,
  };
  return NextResponse.json({ ok: true, data: quote }, { headers: { "Cache-Control": "no-store" } });
}
