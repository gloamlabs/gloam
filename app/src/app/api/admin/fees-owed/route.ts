import { NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/adminAuth";
import { fetchFeesOwed } from "@/lib/feesOwed";
import { logSafe } from "@/lib/logSafe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Admin only: the cash-out fees waiting in every mainnet vault for
 * collectFees(asset), per vault and asset, priced (lib/feesOwed). Read on its
 * own beside /api/admin/metrics, so the Overview paints without waiting for it.
 * `?fresh=1` skips the minute's cache (still one read per 15 seconds at most).
 */
export async function GET(req: Request) {
  if (!(await isAdminAuthenticated())) {
    return NextResponse.json({ ok: false, error: { message: "Admin session required." } }, { status: 401 });
  }
  try {
    const data = await fetchFeesOwed({ force: new URL(req.url).searchParams.get("fresh") === "1" });
    return NextResponse.json({ ok: true, data }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    console.error("gloam_admin_fees_owed", logSafe(e));
    return NextResponse.json({ ok: false, error: { message: "Could not read the fees waiting in the vaults just now." } }, { status: 503 });
  }
}
