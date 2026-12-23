import { StrKey } from "@stellar/stellar-sdk/base";
import { buildSolanaBurn, solanaBalances, solanaBurnStatus } from "@/lib/starknetPrivacy/cctpSolanaServer";
import { MIN_BRING_IN, chainByDomain } from "@/lib/stellarPrivate/cctp";
import { bringInTerms } from "@/lib/stellarPrivate/cctpIn";
import { answer, cctpOn, limit, OFF, readPost, refuse, SOLANA_ADDRESS } from "@/lib/stellarPrivate/cctpRoute";
import { cctpInfo } from "@/lib/stellarPrivate/cctpServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const SOLANA = 5;
const MAX = 10_000_000_000n;
const no = (status: number, message: string) => refuse({ status, code: "solana", message });

/**
 * Bringing USDC in from a Solana wallet (lib/starknetPrivacy/cctpSolanaServer
 * builds the burn). GET ?network=&signature=&lastValid=: where a burn it sent
 * stands. POST { network, owner, balances: true }: the wallet's USDC and SOL.
 * POST { network, owner, amount, to }: the burn for it to sign, `amount` in
 * Circle's units, to the Stellar wallet `to`. The page reads the bytes again
 * before the wallet is asked (cctpIn checkSolanaBurn).
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const on = cctpOn(q.get("network"));
  if (!on || !chainByDomain(on.cctp, SOLANA)) return OFF();
  const signature = q.get("signature") ?? "", lastValid = Number(q.get("lastValid"));
  if (!/^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(signature) || !Number.isSafeInteger(lastValid) || lastValid <= 0) return no(400, "Send ?network=&signature=&lastValid=.");
  return (await limit(req, "stellar-cctp-sol-read", 60)) ?? answer({ status: await solanaBurnStatus(signature, lastValid) });
}

export async function POST(req: Request) {
  const body = await readPost(req);
  if (body instanceof Response) return body;
  const on = cctpOn(body.network);
  const source = on && chainByDomain(on.cctp, SOLANA);
  if (!on || !source) return OFF();
  const owner = typeof body.owner === "string" && SOLANA_ADDRESS.test(body.owner) ? body.owner : null;
  if (!owner) return no(400, "Connect a Solana wallet.");
  if (body.balances === true) {
    const tooMany = await limit(req, "stellar-cctp-sol-read", 60);
    if (tooMany) return tooMany;
    const b = await solanaBalances(owner);
    return answer({ usdc: b.usdc?.toString() ?? null, sol: b.sol?.toString() ?? null });
  }
  const tooMany = await limit(req, "stellar-cctp-sol", 12);
  if (tooMany) return tooMany;
  const amount = typeof body.amount === "string" && /^[0-9]{1,14}$/.test(body.amount) ? BigInt(body.amount) : 0n;
  if (amount < MIN_BRING_IN || amount > MAX) return no(400, "Enter between 1 and 10,000 USDC.");
  if (typeof body.to !== "string" || !StrKey.isValidEd25519PublicKey(body.to)) return no(400, "Connect your Stellar wallet first.");
  const bps = (await cctpInfo(on.cctp)).sources.find((s) => s.domain === SOLANA)?.fastBps ?? null;
  if (bps === null) return no(503, "The bridge fee isn’t available right now. Try again in a minute.");
  const t = bringInTerms({ cctp: on.cctp, source, to: body.to, amount, bps });
  const built = await buildSolanaBurn(owner, { amount, bps, to: t });
  if (built.ok) return answer({ tx: built.tx, lastValidBlockHeight: built.lastValidBlockHeight, bps });
  if (built.reason === "funds") return no(400, "That wallet doesn’t hold enough USDC, or SOL for the network fee.");
  return no(502, built.reason === "rpc" ? "Solana is slow to answer. Try again." : "Couldn’t make that transfer on Solana. Try again.");
}
