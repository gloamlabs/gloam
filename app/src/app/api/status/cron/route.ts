import { NextResponse } from "next/server";
import { webhookSecretOk } from "@/lib/telegramBot/rules";
import { runStatusChecks } from "@/lib/status/checks";
import { recordRun } from "@/lib/status/history";
import { warnRelayGas } from "@/lib/status/gasWarning";
import { botConfig, isOwner } from "@/lib/telegramBot/bot";
import { ownerChats } from "@/lib/telegramBot/store";
import { sendMessage } from "@/lib/telegramBot/telegram";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** To every private chat an owner opened with the bot, as the daily report does. */
async function tellOwners(text: string): Promise<boolean> {
  const c = botConfig();
  const chats = (await ownerChats().catch(() => [])).filter((o) => isOwner({ id: o.chatId, username: o.username || undefined }, c));
  const sent = await Promise.all(chats.map((o) => sendMessage(o.chatId, text)));
  return sent.some((id) => id !== null);
}

/**
 * Runs the status checks and counts them into today's history
 * (lib/status/history), for the 90-day bars on status.gloam.trade. Vercel's
 * cron calls it every 5 minutes (vercel.json) with `Authorization: Bearer
 * <CRON_SECRET>`; without CRON_SECRET nothing gets in. Then it tells the owner
 * about a relay that is low on gas or out of it (lib/status/gasWarning).
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret || !webhookSecretOk(req.headers.get("authorization"), `Bearer ${secret}`)) {
    return NextResponse.json({ ok: false }, { status: 401 });
  }
  const s = await runStatusChecks();
  try {
    await recordRun(s);
  } catch {
    console.error("gloam_status_record_failed");
    return NextResponse.json({ ok: false, code: "store_off" }, { status: 503 });
  }
  // a warning that fails must never fail the checks: it is tried again next run
  try {
    await warnRelayGas(s, { send: tellOwners });
  } catch {
    console.error("gloam_gas_warning_failed");
  }
  // states only: no reasons, no latencies in the logs
  const tally: Record<string, number> = {};
  for (const p of s.parts) tally[p.status] = (tally[p.status] ?? 0) + 1;
  console.log("gloam_status_run", JSON.stringify({ overall: s.overall, ...tally }));
  return NextResponse.json({ ok: true, data: { overall: s.overall, parts: s.parts.length } });
}
