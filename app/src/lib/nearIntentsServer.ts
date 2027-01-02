import "server-only";
import { NextResponse } from "next/server";
import { NEAR_ONECLICK_API, nearQuoteBody, nearRefusal, nearUsdProblem, readNearQuote, readNearStatus, type NearAsk, type NearKind, type NearQuote, type NearStatus } from "./nearIntents";
import { SCREEN_BLOCKED_MESSAGE } from "./screening";
import { screenCoinAddress } from "./screeningServer";
import { SOLANA_WALLET_CHECK_MESSAGE, checkSolanaWallet } from "./solanaRecipient";
import { solanaRpc } from "./solanaRings/partnerAttribution";
import { heliusRpcUrl } from "./solanaRings/server";

/** What the /api/near-intents routes share: 1Click's calls, the far side's checks and one shape of refusal. */

export type NearFail = { ok: false; status: number; message: string };

const BUSY = "The bridge couldn't make a route right now. Try again.";

export function nearFail(status: number, message: string, headers?: HeadersInit) {
  return NextResponse.json({ ok: false, error: { message } }, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

/** The details sent as JSON, or null for anything that isn't an object. */
export async function nearBody(req: Request): Promise<Record<string, unknown> | null> {
  const parsed: unknown = await req.json().catch(() => null);
  return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
}

/** Gloam's partner key, server only. Without one 1Click still quotes, 0.25% dearer. */
function keyHeaders(): Record<string, string> {
  const key = process.env.NEAR_INTENTS_API_KEY?.trim();
  return key ? { "X-API-Key": key } : {};
}

/** 1Click's words for the logs, with anything address-like taken out. */
function loggable(message: string): string {
  return message.slice(0, 300).replace(/[A-Za-z0-9]{25,}|[a-z0-9_.-]+\.(?:near|tg)\b/g, "[address]");
}

/**
 * Whether money may be paid or refunded to an address off the vaults' chains:
 * not sanctioned, and on Solana a wallet, read from Solana itself (a token
 * account or a program would lose it). Solana not answering stops it too.
 */
export async function farSideProblem(kind: NearKind, address: string): Promise<NearFail | null> {
  if (!(await screenCoinAddress(address))) return { ok: false, status: 403, message: SCREEN_BLOCKED_MESSAGE };
  if (kind !== "svm") return null;
  const seen = await checkSolanaWallet(address, solanaRpc(heliusRpcUrl("mainnet") ?? "https://api.mainnet-beta.solana.com"));
  if (seen === "wallet") return null;
  return { ok: false, status: seen === "unavailable" ? 502 : 400, message: SOLANA_WALLET_CHECK_MESSAGE[seen] };
}

/** Ask 1Click for a real quote and check it against what was asked. `tag` names the caller in the logs. */
export async function askNearQuote(ask: NearAsk, tag: string): Promise<{ ok: true; quote: NearQuote } | NearFail> {
  let res: Response;
  try {
    res = await fetch(`${NEAR_ONECLICK_API}/v0/quote`, {
      method: "POST",
      headers: { "content-type": "application/json", ...keyHeaders() },
      body: JSON.stringify(nearQuoteBody(ask)),
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
  } catch {
    return { ok: false, status: 502, message: "Couldn't reach the bridge. Try again." };
  }
  const data = (await res.json().catch(() => null)) as unknown;
  if (!res.ok) {
    const said = data && typeof data === "object" ? (data as { message?: unknown }).message : "";
    const message = typeof said === "string" ? said : "";
    console.warn(`[${tag}] 1Click refused the quote`, { status: res.status, message: loggable(message) });
    const why = nearRefusal(message, ask);
    return { ok: false, status: why ? 400 : 502, message: why ?? BUSY };
  }
  const read = readNearQuote(data, ask);
  if (!read.ok) {
    console.warn(`[${tag}] 1Click's quote didn't match what was asked`, { reason: read.reason });
    return { ok: false, status: 502, message: BUSY };
  }
  const bounds = nearUsdProblem(read.quote.usdIn);
  return bounds ? { ok: false, status: 400, message: bounds } : { ok: true, quote: read.quote };
}

/** Where one deposit address stands. */
export async function askNearStatus(depositAddress: string): Promise<{ ok: true; status: NearStatus } | NearFail> {
  const failed: NearFail = { ok: false, status: 502, message: "Couldn't check the transfer. Trying again." };
  try {
    const res = await fetch(`${NEAR_ONECLICK_API}/v0/status?depositAddress=${encodeURIComponent(depositAddress)}`, {
      headers: keyHeaders(),
      signal: AbortSignal.timeout(10_000),
      cache: "no-store",
    });
    if (res.status === 404) return { ok: false, status: 404, message: "The bridge doesn't see this transfer yet." };
    const status = res.ok ? readNearStatus(await res.json(), depositAddress) : null;
    return status ? { ok: true, status } : failed;
  } catch {
    return failed;
  }
}
