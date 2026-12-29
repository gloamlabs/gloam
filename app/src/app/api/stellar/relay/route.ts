import { after, NextResponse } from "next/server";
import { readCappedBody } from "@/lib/cspReport";
import { countSentMove, relayClientOf } from "@/lib/relayClients";
import { screenStellarAddress } from "@/lib/screeningServer";
import { currentVault, stellarOn, type StellarVault } from "@/lib/stellarPrivate/deployment";
import { parseOp } from "@/lib/stellarPrivate/ops";
import { LOW_XLM, moveWeight } from "@/lib/stellarPrivate/relayPolicy";
import { relayAttempt, relayChain, relayChannels, relayCount, relayMain, relaySend, verifyOp } from "@/lib/stellarPrivate/relayServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Up to three network confirmations before the answer, and one more after it. */
export const maxDuration = 200;

const NO_STORE = { "Cache-Control": "no-store" };
/** A proof is at most 300,000 bytes and a payroll's messages 32,768, in base64, with the numbers around them. */
const MAX_BODY = 460_000;

const refuse = (status: number, code: string, message: string) => NextResponse.json({ ok: false, error: { code, message } }, { status, headers: NO_STORE });
const vaults = (): StellarVault[] => (["mainnet", "testnet"] as const).flatMap((n) => (stellarOn(n) ? (currentVault(n) ?? []) : []));

let seen: { at: number; body: unknown } | undefined;

/**
 * Whether the relay is on for each network and has the XLM to send, and for the status page how much
 * and whether it is near the line where it pauses. Read at most every 20 seconds per instance, and
 * the same answer for everyone.
 */
export async function GET() {
  if (!seen || Date.now() - seen.at > 20_000) {
    const main = relayMain();
    const networks = await Promise.all(vaults().map(async (vault) => {
      const balance = main ? await relayChain(vault, main).balance().catch(() => null) : null;
      const line = LOW_XLM[vault.network];
      return {
        network: vault.network, vault: vault.contract, on: main !== null, funded: balance !== null && balance >= line, relayer: main?.publicKey() ?? null,
        low: balance !== null && balance < 3n * line, balance: balance === null ? null : String(balance),
      };
    }));
    seen = { at: Date.now(), body: { ok: true, networks } };
  }
  return NextResponse.json(seen.body, { headers: NO_STORE });
}

/**
 * Send one proven private move: { vault, op } (lib/stellarPrivate/ops). It answers with the hash
 * of the transaction that moves the money once the network has taken it, and the page follows that.
 */
export async function POST(req: Request) {
  const on = vaults();
  if (!on.length) return refuse(404, "off", "Stellar is not on here.");
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return refuse(403, "forbidden", "Forbidden.");
  const main = relayMain();
  if (!main) return refuse(503, "relay_off", "Gloam’s Stellar relay isn’t set up yet.");
  let body: { vault?: unknown; op?: unknown } | null;
  try {
    const text = await readCappedBody(req, MAX_BODY);
    if (text === null) return refuse(413, "too_large", "That request is too large.");
    body = JSON.parse(text);
  } catch {
    return refuse(400, "bad_request", "Send { vault, op }.");
  }
  const vault = on.find((v) => v.contract === body?.vault);
  const op = parseOp(body?.op);
  if (!vault || !op) return refuse(400, "bad_request", "Send { vault, op }.");
  const tooMany = await relayAttempt(req, vault);
  if (tooMany) return refuse(tooMany.status, tooMany.code, tooMany.message);

  const out = await relaySend({
    op, vault, main,
    channels: relayChannels(main),
    chain: relayChain(vault, main),
    verify: (o) => verifyOp(o, new URL(req.url).origin + "/circuits"),
    screen: screenStellarAddress,
    count: () => relayCount(req, vault, process.env, Date.now(), moveWeight(op), op.kind === "unshield"),
  });
  if (!out.ok) return refuse(out.status, out.code, out.message);
  after(out.finish);
  countSentMove(relayClientOf(req), "stellar", vault.network === "testnet");
  return NextResponse.json({ ok: true, hash: out.hash }, { headers: NO_STORE });
}
