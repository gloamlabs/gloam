import { after, NextResponse, type NextRequest } from "next/server";
import { isNetworkKey } from "@/lib/networks";
import { getVaultHistory } from "@/lib/vaultHistoryServer";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import { WalkUnfinishedError } from "@/lib/walkInParts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const NO_STORE = { "Cache-Control": "no-store" };
/** Requests per IP per minute that reach the function (the CDN answers most). A rebuild asks once. */
const PER_IP_PER_MIN = 30;

/**
 * GET /api/vault-history?network=<key>[&vault=old]
 *
 * The live vault's public history as a wallet-notes rebuild reads it
 * (lib/vaultHistory): every deposit, private send and cash out with what it
 * shows on chain, and every message on the network's payment board, so a
 * fresh browser finds its notes from one request instead of walking the chain.
 * The request names only the network: the same URL and the same answer for
 * everyone, so it is cacheable at the CDN and says nothing about who asks or
 * which notes are theirs. The app checks the copy against the pool on chain
 * before using it, and reads the chain itself if it does not match.
 */
export async function GET(req: NextRequest) {
  const key = req.nextUrl.searchParams.get("network");
  if (!isNetworkKey(key)) {
    return NextResponse.json({ error: "unknown_network" }, { status: 400, headers: NO_STORE });
  }
  const rate = await hitRateLimit(clientIp(req), "vault-history", PER_IP_PER_MIN);
  if (!rate.allowed) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: { ...NO_STORE, "Retry-After": String(rate.retryAfterSec) } },
    );
  }
  // "old": the network's vault before its post-quantum one, while notes move out of it
  const vault = req.nextUrl.searchParams.get("vault") === "old" ? "old" : "live";
  try {
    // A refresh of the kept copy runs after the response is sent.
    const history = await getVaultHistory(key, (task) => after(task), vault);
    if (!history) return NextResponse.json({ error: "no_live_pool" }, { status: 404, headers: NO_STORE });
    return NextResponse.json(history, {
      headers: {
        // The app reads anything after `toBlock` from the chain itself, so a
        // slightly old copy only costs it a slightly wider read.
        "Cache-Control": "public, max-age=0, s-maxage=3, stale-while-revalidate=30",
      },
    });
  } catch (e) {
    // a long first read, kept in parts: the next request carries on from where this one stopped
    if (e instanceof WalkUnfinishedError) {
      return NextResponse.json({ error: "warming" }, { status: 503, headers: { ...NO_STORE, "Retry-After": "15" } });
    }
    return NextResponse.json({ error: "unavailable" }, { status: 503, headers: NO_STORE });
  }
}
