import { NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/adminAuth";
import { FEED_PAGE, feedPage, parseCursor } from "@/lib/adminFeed";
import { logSafe } from "@/lib/logSafe";
import { FEED_KEEP, onchainFeed } from "@/lib/onchainMetrics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Admin only: the Overview's Recent activity, a page further back. The rows
 * after `after` (a cursor, lib/adminFeed) in one side's feed, `limit` of them
 * (25 unless asked, 100 at most), from the feed lib/onchainMetrics keeps with
 * its snapshot: the same rows the Overview shows first, read from the same
 * events. A private payment or swap carries no asset or amount, as there.
 *
 *   GET /api/admin/activity?env=mainnet&after=<cursor>&limit=25
 */
export async function GET(req: Request) {
  if (!(await isAdminAuthenticated())) {
    return NextResponse.json({ ok: false, error: { message: "Admin session required." } }, { status: 401 });
  }
  const q = new URL(req.url).searchParams;
  const env = q.get("env") ?? "mainnet";
  if (env !== "mainnet" && env !== "testnet") {
    return NextResponse.json({ ok: false, error: { message: "env is mainnet or testnet." } }, { status: 400 });
  }
  const rawAfter = q.get("after");
  const after = rawAfter ? parseCursor(rawAfter) : null;
  if (rawAfter && !after) {
    return NextResponse.json({ ok: false, error: { message: "That page marker is not one this page made." } }, { status: 400 });
  }
  const asked = Number(q.get("limit") ?? FEED_PAGE);
  const limit = Number.isInteger(asked) && asked > 0 ? Math.min(asked, 100) : FEED_PAGE;
  try {
    const feed = await onchainFeed();
    if (!feed) {
      return NextResponse.json({ ok: false, error: { message: "The older activity is still being read. Try again in a minute." } }, { status: 503 });
    }
    const rows = feed[env];
    const page = feedPage(rows, after, limit);
    return NextResponse.json(
      { ok: true, data: { rows: page.rows, more: page.more, kept: rows.length, cap: FEED_KEEP, at: feed.at } },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (e) {
    console.error("gloam_admin_activity", logSafe(e));
    return NextResponse.json({ ok: false, error: { message: "Could not read more activity just now." } }, { status: 503 });
  }
}
