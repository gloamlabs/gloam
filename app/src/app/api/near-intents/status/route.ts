import { NextResponse } from "next/server";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import { NEAR_IN_ENABLED, anyDepositAddress } from "@/lib/nearIntents";
import { askNearStatus, nearFail } from "@/lib/nearIntentsServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Status checks per IP per minute. The screens ask every 5 seconds. */
const RATE_LIMIT = 30;

/** Where a NEAR Intents transfer stands: ?depositAddress= from its quote. The stage and the payout's hash, no wallet. */
export async function GET(req: Request) {
  if (!NEAR_IN_ENABLED) return nearFail(404, "This route isn't on here.");
  const rate = await hitRateLimit(clientIp(req), "near-status", RATE_LIMIT);
  if (!rate.allowed) return nearFail(429, "Too many checks. Wait a minute.", { "Retry-After": String(rate.retryAfterSec) });
  const depositAddress = new URL(req.url).searchParams.get("depositAddress") ?? "";
  if (!anyDepositAddress(depositAddress)) return nearFail(400, "Unknown transfer.");
  const got = await askNearStatus(depositAddress);
  if (!got.ok) return nearFail(got.status, got.message);
  return NextResponse.json({ ok: true, data: got.status }, { headers: { "Cache-Control": "no-store" } });
}
