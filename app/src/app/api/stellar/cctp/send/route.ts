import { StrKey } from "@stellar/stellar-sdk/base";
import { encodeExit, parseExit } from "@/lib/stellarPrivate/cctpOut";
import { answer, cctpOn, limit, OFF, readPost, refuse, RELAY_OFF, relayDeps } from "@/lib/stellarPrivate/cctpRoute";
import { cctpCount, keptExit, sendExit } from "@/lib/stellarPrivate/cctpServer";
import { relayCaps } from "@/lib/stellarPrivate/relayPolicy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 180;

/**
 * Send on what waits at an exit: POST { network, exit }, its terms. It burns
 * once, and answers with that burn however often it is asked. POST { network,
 * address } answers the terms kept for that exit, for an account that opened
 * on another device; the page checks they make that address.
 */
export async function POST(req: Request) {
  const body = await readPost(req);
  if (body instanceof Response) return body;
  const on = cctpOn(body.network);
  if (!on) return OFF();
  const tooMany = await limit(req, "stellar-cctp-send", 30);
  if (tooMany) return tooMany;
  if (typeof body.address === "string") {
    if (!StrKey.isValidContract(body.address)) return refuse({ status: 400, code: "bad_request", message: "That isn’t a contract’s address." });
    try {
      const kept = await keptExit(on.vault.network, body.address);
      return kept ? answer({ exit: encodeExit(kept.terms), burn: kept.burn }) : refuse({ status: 404, code: "unknown_exit", message: "Gloam has no record of that address." });
    } catch {
      return refuse({ status: 503, code: "relay_unavailable", message: "Gloam couldn’t look that up. Try again shortly." });
    }
  }
  const terms = parseExit(body.exit);
  if (!terms) return refuse({ status: 400, code: "bad_request", message: "Send { network, exit }." });
  const deps = relayDeps(on);
  if (!deps) return RELAY_OFF();
  const out = await sendExit({ ...deps, terms, ...cctpCount(req, on.vault, relayCaps(on.vault.network === "mainnet", process.env).spendPerDay) });
  return out.ok ? answer({ burn: out.burn }) : refuse(out);
}
