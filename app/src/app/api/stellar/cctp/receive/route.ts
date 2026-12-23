import { chainByDomain } from "@/lib/stellarPrivate/cctp";
import { answer, cctpOn, limit, OFF, readPost, refuse, RELAY_OFF, relayDeps } from "@/lib/stellarPrivate/cctpRoute";
import { cctpCount, receiveIn } from "@/lib/stellarPrivate/cctpServer";
import { relayCaps } from "@/lib/stellarPrivate/relayPolicy";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

/**
 * Deliver a bring-in: POST { network, domain, tx }, the burn's network and
 * transaction. The message comes from Circle, not from the page, and goes to
 * the wallet it names. Asking again after it arrived answers the same.
 */
export async function POST(req: Request) {
  const body = await readPost(req);
  if (body instanceof Response) return body;
  const on = cctpOn(body.network);
  if (!on) return OFF();
  const source = typeof body.domain === "number" ? chainByDomain(on.cctp, body.domain) : null;
  const tx = typeof body.tx === "string" ? body.tx : "";
  if (!source || !(source.kind === "evm" ? /^0x[0-9a-fA-F]{64}$/ : /^[1-9A-HJ-NP-Za-km-z]{64,90}$/).test(tx)) return refuse({ status: 400, code: "bad_request", message: "Send { network, domain, tx }." });
  const deps = relayDeps(on);
  if (!deps) return RELAY_OFF();
  const tooMany = await limit(req, "stellar-cctp-receive", 20);
  if (tooMany) return tooMany;
  const out = await receiveIn({ ...deps, domain: source.domain, tx, ...cctpCount(req, on.vault, relayCaps(on.vault.network === "mainnet", process.env).spendPerDay) });
  return out.ok ? answer(out) : refuse(out);
}
