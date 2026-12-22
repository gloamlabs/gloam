import { NextResponse } from "next/server";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import { isPayReason } from "@/lib/payReason";
import { addPayReason } from "@/lib/payReasonStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** A browser sends one of these a month; the rest is noise. */
const PER_IP_PER_HOUR = 6;
const MAX_BODY = 100;

const done = (status: number) => new NextResponse(null, { status, headers: { "Cache-Control": "no-store" } });

/**
 * "What was this for?" (lib/payReason). The body is exactly { a: answer, env }
 * and nothing else: any other field is refused. It adds 1 to that answer's
 * total. No cookie, id, IP, user agent, wallet or time is kept.
 */
export async function POST(req: Request) {
  // shared across instances (not a local bucket), so a total is harder to pad
  const rate = await hitRateLimit(clientIp(req), "pay-reason", PER_IP_PER_HOUR, Date.now(), 3_600);
  if (!rate.allowed) return done(429);
  let body: Record<string, unknown>;
  try {
    const text = await req.text();
    if (text.length > MAX_BODY) return done(413);
    const parsed = JSON.parse(text) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return done(400);
    body = parsed as Record<string, unknown>;
  } catch {
    return done(400);
  }
  if (Object.keys(body).some((k) => k !== "a" && k !== "env")) return done(400);
  const { a, env } = body;
  if (!isPayReason(a) || (env !== "mainnet" && env !== "testnet")) return done(400);
  // A recording-demo build (lib/demoFlag) plays everything back in the browser; none of it is a payment.
  if (process.env.NEXT_PUBLIC_GLOAM_DEMO === "1") return done(204);
  try {
    await addPayReason(a, env);
  } catch {
    // counting is best effort
  }
  return done(204);
}
