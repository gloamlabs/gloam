import { CCTP_INFO_OFF } from "@/lib/stellarPrivate/cctp";
import { answer, cctpOn, limit, OFF } from "@/lib/stellarPrivate/cctpRoute";
import { cctpInfo } from "@/lib/stellarPrivate/cctpServer";
import { relayMain } from "@/lib/stellarPrivate/relayServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * USDC between Stellar and other networks (lib/stellarPrivate/cctp): GET
 * ?network= answers whether it is on, Circle's fee from each network money can
 * come from, and its delivery fee to each one a cash out can go to.
 */
export async function GET(req: Request) {
  const on = cctpOn(new URL(req.url).searchParams.get("network"));
  if (!on) return OFF();
  if (!relayMain()) return answer(CCTP_INFO_OFF);
  return (await limit(req, "stellar-cctp-info", 60)) ?? answer(await cctpInfo(on.cctp));
}
