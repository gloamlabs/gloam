import { Server } from "@stellar/stellar-sdk/rpc";
import { after, type NextRequest } from "next/server";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import { cacheGetJson, cacheSetJson } from "@/lib/tractionStore";
import { answerSoon } from "@/lib/stellarPrivate/answerSoon";
import { advanceIndex, type State } from "@/lib/stellarPrivate/indexServer";
import { currentVault, stellarOn, type StellarVault } from "@/lib/stellarPrivate/deployment";
import { stellarUpstream } from "@/lib/stellarPrivate/relayServer";

export const runtime = "nodejs";
export const maxDuration = 60;

type Index = { state: State; pending?: Promise<void>; last: number };
const indexes = new Map<string, Index>();

async function update(vault: StellarVault, index: Index) {
  const key = "gloam:stellar:history-ids:v1:" + vault.contract;
  if (!index.state.progress && !index.state.complete) index.state = await cacheGetJson<State>(key) ?? {};
  index.state = await advanceIndex(new Server(stellarUpstream(vault), { timeout: 5000 }), index.state, undefined, vault);
  await cacheSetJson(key, index.state, 30 * 86400);
}

// Only IDs. The same answer for every caller. No private wallet data or
// encrypted payloads in the index. An older answer just shortens the batch.
export async function GET(req: NextRequest) {
  const headers = { "Cache-Control": "no-store" };
  const mainnet = req.nextUrl.searchParams.get("network") === "mainnet";
  const vault = mainnet && !stellarOn("mainnet") ? null : currentVault(mainnet ? "mainnet" : "testnet");
  if (!vault) return new Response(null, { status: 404, headers });
  const rate = await hitRateLimit(clientIp(req), "stellar-history-ids", 30);
  if (!rate.allowed) return new Response(null, { status: 429, headers });
  const index = indexes.get(vault.contract) ?? { state: {}, last: 0 };
  indexes.set(vault.contract, index);
  if (!index.pending && Date.now() - index.last > 3000) {
    index.last = Date.now();
    index.pending = update(vault, index).finally(() => { index.pending = undefined; });
  }
  // A slow node must not hold up a caller who could use the list from before.
  const refresh = index.pending;
  if (refresh) after(() => refresh.catch(() => {}));
  await answerSoon(refresh, () => Boolean(index.state.complete));
  if (!index.state.complete) return new Response(null, { status: 503, headers: { ...headers, "Retry-After": "5" } });
  return Response.json(index.state.complete, { headers: { "Cache-Control": "public, max-age=0, s-maxage=5" } });
}
