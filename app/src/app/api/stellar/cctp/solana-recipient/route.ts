import { SCREEN_BLOCKED_MESSAGE } from "@/lib/screening";
import { screenOtherChainAddresses } from "@/lib/screeningServer";
import { solanaRecipientState } from "@/lib/starknetPrivacy/cctpOutSolanaServer";
import { chainByDomain } from "@/lib/stellarPrivate/cctp";
import { answer, cctpOn, limit, OFF, readPost, refuse, SOLANA_ADDRESS } from "@/lib/stellarPrivate/cctpRoute";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 15;

/**
 * POST { network, to: <a Solana address> }: what a cash out there needs, before
 * anything is proved: whether it is a wallet Circle can deliver to, its USDC
 * account, and whether that exists yet. A listed address stops here. The relay
 * screens and checks it again before it sends.
 */
export async function POST(req: Request) {
  const body = await readPost(req);
  if (body instanceof Response) return body;
  const on = cctpOn(body.network);
  if (!on?.cctp.exitFactory || !chainByDomain(on.cctp, 5)) return OFF();
  const to = typeof body.to === "string" ? body.to.trim() : "";
  if (!SOLANA_ADDRESS.test(to)) return refuse({ status: 400, code: "bad_address", message: "That isn’t a Solana address." });
  const tooMany = await limit(req, "stellar-cctp-look", 120);
  if (tooMany) return tooMany;
  if (!(await screenOtherChainAddresses([to]))) return refuse({ status: 403, code: "screened", message: SCREEN_BLOCKED_MESSAGE });
  const state = await solanaRecipientState(to);
  return state.ok ? answer(state) : refuse({ status: state.code === "unavailable" ? 502 : 422, code: state.code, message: state.message });
}
