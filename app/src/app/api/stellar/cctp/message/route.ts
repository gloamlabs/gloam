import { irisBurnFrom, irisBurnTo } from "@/lib/cctpIris";
import { CCTP_STELLAR_DOMAIN, chainByDomain } from "@/lib/stellarPrivate/cctp";
import { checkReceive } from "@/lib/stellarPrivate/cctpIn";
import { answer, cctpOn, limit, OFF, refuse } from "@/lib/stellarPrivate/cctpRoute";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 20;

const TX = { stellar: /^[0-9a-f]{64}$/, evm: /^0x[0-9a-fA-F]{64}$/, svm: /^[1-9A-HJ-NP-Za-km-z]{64,90}$/ };

/**
 * Where a transfer stands with Circle, which the page never asks itself.
 * GET ?network=&domain=27&tx=<the burn on Stellar>: a cash out, pending, signed,
 * or delivered. GET ?network=&domain=<another network>&tx=<the burn there>: a
 * bring-in, pending (`unseen` while Circle has nothing from that transaction)
 * or signed, and what lands in which wallet.
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const on = cctpOn(q.get("network"));
  if (!on) return OFF();
  const domain = Number(q.get("domain") || NaN), tx = q.get("tx") ?? "";
  const out = domain === CCTP_STELLAR_DOMAIN;
  const source = out ? null : chainByDomain(on.cctp, domain);
  if (!(out ? TX.stellar : source && TX[source.kind])?.test(tx)) return refuse({ status: 400, code: "bad_request", message: "Send ?network=&domain=&tx=." });
  const tooMany = await limit(req, "stellar-cctp-look", 120);
  if (tooMany) return tooMany;
  const none = refuse({ status: 404, code: "no_transfer", message: "That transaction has no USDC transfer Gloam makes." });
  try {
    if (out) {
      const m = await irisBurnFrom(on.cctp, CCTP_STELLAR_DOMAIN, tx);
      if (!m) return none;
      // "complete" is Circle's signature. The money is there once Circle says its delivery is.
      return m.status === "pending" ? answer({ status: "pending" })
        : answer({ status: m.forwardState === "COMPLETE" ? "delivered" : "signed", failed: m.forwardState === "FAILED", mint: m.destinationMintTxHash });
    }
    const m = await irisBurnTo(on.cctp, domain, tx, CCTP_STELLAR_DOMAIN);
    if (!m) return none;
    if (m.status === "pending") return answer({ status: "pending", ...(m.unseen && { unseen: true }) });
    const check = checkReceive(m.decoded, on.cctp);
    return check.ok ? answer({ status: "signed", to: check.to, amount: String(check.amount) }) : none;
  } catch {
    return refuse({ status: 502, code: "circle_unavailable", message: "The bridge is slow to answer. Trying again." });
  }
}
