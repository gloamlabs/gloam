import { after } from "next/server";
import { countSentMove, relayClientOf } from "@/lib/relayClients";
import { parseExit } from "@/lib/stellarPrivate/cctpOut";
import { answer, cctpOn, readPost, refuse, RELAY_OFF, relayDeps } from "@/lib/stellarPrivate/cctpRoute";
import { cashOutAcross, cctpCount, sendExit } from "@/lib/stellarPrivate/cctpServer";
import { pinnedVault } from "@/lib/stellarPrivate/deployment";
import { parseOp } from "@/lib/stellarPrivate/ops";
import { relayCaps } from "@/lib/stellarPrivate/relayPolicy";
import { relayAttempt, relayCount, verifyOp } from "@/lib/stellarPrivate/relayServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** The relay's 200 seconds, then sending the exit on after the answer. */
export const maxDuration = 300;

/** The relay's own (api/stellar/relay), and the terms. */
const MAX_BODY = 422_000;

/**
 * Cash out to another network: POST { vault, op, exit }, the proven cash out
 * and the terms of the exit it pays (lib/stellarPrivate/cctpOut). It answers
 * with the hash of the cash out once the network has taken it, then sends the
 * exit on by itself. The page asks for that too (send), and only one goes.
 */
export async function POST(req: Request) {
  const body = await readPost(req, MAX_BODY);
  if (body instanceof Response) return body;
  const pinned = typeof body.vault === "string" ? pinnedVault(body.vault) : null;
  const on = pinned && cctpOn(pinned.network);
  const op = parseOp(body.op), terms = parseExit(body.exit);
  if (!on || on.vault !== pinned || !op || !terms) return refuse({ status: 400, code: "bad_request", message: "Send { vault, op, exit }." });
  const { vault } = on;
  const deps = relayDeps(on);
  if (!deps) return RELAY_OFF();
  const tooMany = await relayAttempt(req, vault);
  if (tooMany) return refuse(tooMany);
  const out = await cashOutAcross({ ...deps, op, terms, verify: (o) => verifyOp(o, new URL(req.url).origin + "/circuits"), count: () => relayCount(req, vault, process.env, Date.now(), 1, true) });
  if (!out.ok) return refuse(out);
  after(async () => {
    await out.finish();
    const sent = await sendExit({ ...deps, terms, ...cctpCount(req, vault, relayCaps(vault.network === "mainnet", process.env).spendPerDay) });
    // The page asks again, and so does the account the next time it opens.
    if (!sent.ok) console.warn("gloam_stellar_exit", JSON.stringify({ why: sent.code }));
  });
  countSentMove(relayClientOf(req), "stellar", vault.network === "testnet");
  return answer({ hash: out.hash });
}
