import { NextResponse } from "next/server";
import { isLinkTag, isTagStep } from "@/lib/linkTags";
import { addTag } from "@/lib/linkTagStore";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";

/** One visit sends one or two. */
const PER_IP_PER_MIN = 20;

/**
 * Counts for the links Gloam posts (lib/linkTags). The body is a tag from the
 * fixed lists and which of two steps it was; nothing else is read or kept: no
 * cookie, no id, no IP, no user agent, no page. Each call adds 1 to today's total.
 */
export async function POST(req: Request) {
  const rate = await hitRateLimit(clientIp(req), "linktag", PER_IP_PER_MIN);
  if (!rate.allowed) return new NextResponse(null, { status: 429 });
  let t: unknown;
  let s: unknown;
  try {
    const text = await req.text();
    if (text.length > 100) return new NextResponse(null, { status: 413 });
    ({ t, s } = JSON.parse(text) as { t?: unknown; s?: unknown });
  } catch {
    return new NextResponse(null, { status: 400 });
  }
  if (!isLinkTag(t) || !isTagStep(s)) return new NextResponse(null, { status: 400 });
  try {
    await addTag(t, s);
  } catch {
    // counting is best effort
  }
  return new NextResponse(null, { status: 204 });
}
