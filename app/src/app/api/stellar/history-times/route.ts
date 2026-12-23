import { Server } from "@stellar/stellar-sdk/rpc";
import { after, type NextRequest } from "next/server";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import { cacheGetJson, cacheSetJson } from "@/lib/tractionStore";
import { answerSoon } from "@/lib/stellarPrivate/answerSoon";
import { currentVault, stellarOn, type StellarVault } from "@/lib/stellarPrivate/deployment";
import { stellarUpstream } from "@/lib/stellarPrivate/relayServer";
import { advanceTimes, emptyTimes, mergeTimes, timesValid, type TimesState } from "@/lib/stellarPrivate/timesServer";

export const runtime = "nodejs";
export const maxDuration = 60;

type Kept = { state: TimesState | null; pending?: Promise<void>; last: number };
const lists = new Map<string, Kept>();
/** Kept long: a node forgets an event after about a week, and then this is the only copy of its time. */
const KEEP = 400 * 86400;

async function update(vault: StellarVault, kept: Kept) {
  const key = "gloam:stellar:history-times:v1:" + vault.contract;
  const saved = await cacheGetJson<TimesState>(key);
  // Another server may have read further, or kept what this one missed.
  const before = [kept.state, saved].filter((s): s is TimesState => timesValid(s, vault)).reduce(mergeTimes, emptyTimes(vault));
  kept.state = before;
  kept.state = await advanceTimes(new Server(stellarUpstream(vault), { timeout: 8000 }), before, vault);
  if (kept.state.through !== saved?.through || kept.state.rows.length !== saved.rows.length) await cacheSetJson(key, kept.state, KEEP);
}

// Every record in the vault with its transaction and time: public already, and the same answer for
// every caller. A caller finds its own rows on its own device and never says which they are.
export async function GET(req: NextRequest) {
  const headers = { "Cache-Control": "no-store" };
  const mainnet = req.nextUrl.searchParams.get("network") === "mainnet";
  const vault = mainnet && !stellarOn("mainnet") ? null : currentVault(mainnet ? "mainnet" : "testnet");
  if (!vault) return new Response(null, { status: 404, headers });
  const rate = await hitRateLimit(clientIp(req), "stellar-history-times", 30);
  if (!rate.allowed) return new Response(null, { status: 429, headers });
  const kept = lists.get(vault.contract) ?? { state: null, last: 0 };
  lists.set(vault.contract, kept);
  if (!kept.pending && Date.now() - kept.last > 5000) {
    kept.last = Date.now();
    kept.pending = update(vault, kept).finally(() => { kept.pending = undefined; });
  }
  const refresh = kept.pending;
  if (refresh) after(() => refresh.catch(() => {}));
  await answerSoon(refresh, () => Boolean(kept.state?.rows.length));
  if (!kept.state?.rows.length) return new Response(null, { status: 503, headers: { ...headers, "Retry-After": "10" } });
  return Response.json({ vault: vault.contract, rows: kept.state.rows }, { headers: { "Cache-Control": "public, max-age=0, s-maxage=5" } });
}
