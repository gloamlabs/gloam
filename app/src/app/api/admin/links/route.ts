import { NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/adminAuth";
import { readTags } from "@/lib/linkTagStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DAYS = 30;

/** Admin only: visits from the links Gloam posted, by tag, over the last 30 UTC days (lib/linkTags). */
export async function GET() {
  if (!(await isAdminAuthenticated())) {
    return NextResponse.json({ ok: false, error: { message: "Admin session required." } }, { status: 401 });
  }
  try {
    return NextResponse.json({ ok: true, data: { days: DAYS, rows: await readTags(DAYS) } }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return NextResponse.json({ ok: false, error: { message: "Could not read the link counts just now." } }, { status: 503 });
  }
}
