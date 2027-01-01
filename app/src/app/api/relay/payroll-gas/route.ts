import { NextResponse } from "next/server";
import { isAddress, type Address } from "viem";
import { logSafe } from "@/lib/logSafe";
import { clientIp, hitRateLimit } from "@/lib/mcpRemote/rateLimit";
import { KvUnavailableError } from "@/lib/partnersKv";
import { PAYROLL_MAX_ROWS } from "@/lib/payrollLimits";
import { RelayError, networkForChain, relayGasState } from "@/lib/relay/server";
import { GasPassError, claimGasPass, payrollGasQuote } from "@/lib/relay/payrollGas";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** A page asks again as its list grows, and a run a few times as it pays. */
const PER_IP = 120;
const WINDOW_SEC = 600;
const MAX_BODY = 2_000;

/**
 * A payroll run's gas (lib/payrollGas). Body, JSON:
 *  - { action: "quote", chainId, asset, people } answers { ok, amount, most }: what the run
 *    pays for its gas, in base units of its asset (null when it pays none), and how many
 *    people the relay can pay there now (null when that couldn't be read).
 *  - { action: "claim", chainId, secret, asset, amount, tx? } for a cash out of exactly that
 *    to Gloam's treasury that landed, answers { ok, tx, token }: the run's pass. `secret` is
 *    the key of the balance entry it spent, which is empty by then. It is never kept.
 */
export async function POST(req: Request) {
  const refuse = (error: string, status: number, code: string) => NextResponse.json({ ok: false, error, code }, { status });
  try {
    if (!(await hitRateLimit(clientIp(req), "payroll-gas", PER_IP, Date.now(), WINDOW_SEC)).allowed) {
      return refuse("Too many requests from this device. Wait a few minutes.", 429, "rate_limit");
    }
    const raw = await req.text();
    if (raw.length > MAX_BODY) return refuse("Invalid request.", 400, "bad_request");
    let body: Record<string, unknown> | null = null;
    try {
      body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      /* refused below */
    }
    if (!body || typeof body !== "object") return refuse("Invalid request.", 400, "bad_request");
    const net = networkForChain(body.chainId);
    const gas = relayGasState(net);
    if (body.action === "claim") return NextResponse.json({ ok: true, ...(await claimGasPass(net, body, gas.client)) });
    if (body.action !== "quote") return refuse("Invalid request.", 400, "bad_request");
    const { asset, people } = body;
    if (typeof asset !== "string" || !isAddress(asset, { strict: false }) || !Number.isInteger(people) || (people as number) < 1 || (people as number) > PAYROLL_MAX_ROWS) {
      return refuse("Invalid request.", 400, "bad_request");
    }
    return NextResponse.json({ ok: true, ...(await payrollGasQuote(net, asset as Address, people as number, gas)) });
  } catch (e) {
    if (e instanceof GasPassError || e instanceof RelayError) return refuse(e.message, e.status, e.code);
    if (e instanceof KvUnavailableError) return refuse("Couldn't check that payment right now. Try again shortly.", 503, "storage");
    console.error("gloam_payroll_gas", logSafe(e));
    return refuse("Couldn't read the network cost right now. Try again in a minute.", 500, "internal");
  }
}
