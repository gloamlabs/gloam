import { Server } from "@stellar/stellar-sdk/rpc";
import type { NextRequest } from "next/server";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import { cacheGetJson, cacheSetJson } from "@/lib/tractionStore";
import { advanceIndex, type State } from "@/lib/stellarPrivate/indexServer";
import { TEST_VAULT } from "@/lib/stellarPrivate/deployment";

export const runtime = "nodejs";
export const maxDuration = 60;

const key = "gloam:stellar:history-ids:v1:" + TEST_VAULT.contract;
const server = new Server("https://soroban-testnet.stellar.org", { timeout: 5000 });
let state: State = {};
let pending: Promise<void> | undefined;
let last = 0;

async function update() {
  if (!state.progress && !state.complete) state = await cacheGetJson<State>(key) ?? {};
  state = await advanceIndex(server, state);
  await cacheSetJson(key, state, 30 * 86400);
}

// Only IDs. The same answer for every caller. No private wallet data or
// encrypted payloads in the index. An older answer just shortens the batch.
export async function GET(req: NextRequest) {
  const headers = { "Cache-Control": "no-store" };
  const rate = await hitRateLimit(clientIp(req), "stellar-history-ids", 30);
  if (!rate.allowed) return new Response(null, { status: 429, headers });
  if (!pending && Date.now() - last > 3000) {
    last = Date.now();
    pending = update().finally(() => { pending = undefined; });
  }
  try { await pending; } catch { /* A previous complete prefix can still be useful. */ }
  if (!state.complete) return new Response(null, { status: 503, headers: { ...headers, "Retry-After": "5" } });
  return Response.json(state.complete, { headers: { "Cache-Control": "public, max-age=0, s-maxage=5" } });
}
