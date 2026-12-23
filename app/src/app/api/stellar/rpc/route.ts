import { NextResponse } from "next/server";
import { readCappedBody } from "@/lib/cspReport";
import { clientIp, hitBatchedCount } from "@/lib/mcpRemote/rateLimit";
import { currentVault, stellarOn } from "@/lib/stellarPrivate/deployment";
import { RPC_MAX_BODY, depositFrom, rpcAllowed, type RpcCall } from "@/lib/stellarPrivate/rpcPolicy";
import { screenStellarAddress } from "@/lib/screeningServer";
import { stellarUpstream } from "@/lib/stellarPrivate/relayServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 45;

const NO_STORE = { "Cache-Control": "no-store" };
/** Opening an account reads the vault's whole history, 200 records a call. */
const PER_IP_PER_MIN = 600;

const fail = (status: number, id: unknown, code: number, message: string) =>
  NextResponse.json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }, { status, headers: NO_STORE });

/**
 * Gloam's Stellar mainnet node: the app reads through this, so the provider sees Gloam's server
 * and not the person, and its address stays here. Same-origin pages only, the calls in
 * lib/stellarPrivate/rpcPolicy, held per IP. Nothing is logged.
 */
export async function POST(req: Request) {
  const vault = currentVault("mainnet");
  if (!vault || !stellarOn("mainnet")) return fail(404, null, -32601, "Stellar is not on here.");
  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin") return fail(403, null, -32600, "Forbidden");
  let call: (RpcCall & { id?: unknown }) | null;
  try {
    const text = await readCappedBody(req, RPC_MAX_BODY);
    if (text === null) return fail(413, null, -32600, "Request too large");
    call = JSON.parse(text);
  } catch {
    return fail(400, null, -32700, "Parse error");
  }
  const rate = await hitBatchedCount(clientIp(req), "stellar-rpc", 1, PER_IP_PER_MIN, { slack: 15, syncMs: 60_000 });
  if (!rate.allowed) return fail(429, call?.id, -32005, "Too many requests");
  if (!call || !rpcAllowed(call, vault)) return fail(200, call?.id, -32601, "Method not allowed");
  // The app asks /api/screen before the wallet signs; this holds for anything that didn't.
  if (call.method === "sendTransaction") {
    const from = depositFrom((call.params as { transaction?: unknown }).transaction, vault);
    if (!from || !(await screenStellarAddress(from))) return fail(200, call.id, -32600, "Not allowed");
  }
  try {
    const res = await fetch(stellarUpstream(vault), {
      method: "POST", headers: { "content-type": "application/json" }, cache: "no-store", signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({ jsonrpc: "2.0", id: call.id ?? 1, method: call.method, ...(call.params === undefined ? {} : { params: call.params }) }),
    });
    if (!res.ok) return fail(502, call.id, -32603, "Upstream unavailable");
    return new Response(await res.text(), { headers: { ...NO_STORE, "Content-Type": "application/json" } });
  } catch {
    return fail(502, call.id, -32603, "Upstream unavailable");
  }
}
