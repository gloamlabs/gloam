import "server-only";

/**
 * Circle's attestation service (Iris), server side: the requests every CCTP
 * route of Gloam's makes, whichever chain its end is on (lib/cctp reads the
 * answers). Circle allows 40 requests a second; Gloam's own limits sit far
 * below that.
 */
import { irisMessageFrom, irisOutboundFrom, type IrisMessage, type IrisOutbound } from "./cctp";

/** Which of Circle's two services: `iris` is its base URL. */
export type Iris = { iris: string };

const IRIS_TIMEOUT_MS = 10_000;

/** One GET to Iris. */
export async function irisGet(at: Iris, path: string, fetcher: typeof fetch = fetch): Promise<{ status: number; json: unknown }> {
  const res = await fetcher(`${at.iris}${path}`, { headers: { accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(IRIS_TIMEOUT_MS) });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

/** Ask Circle to sign a fast transfer's message again (a new expiration), by its nonce. */
export async function irisReattest(at: Iris, nonce: string, fetcher: typeof fetch = fetch): Promise<boolean> {
  const res = await fetcher(`${at.iris}/v2/reattest/${encodeURIComponent(nonce)}`, { method: "POST", cache: "no-store", signal: AbortSignal.timeout(IRIS_TIMEOUT_MS) });
  return res.ok;
}

const messages = async (at: Iris, domain: number, tx: string, fetcher: typeof fetch): Promise<unknown> => {
  const r = await irisGet(at, `/v2/messages/${domain}?transactionHash=${encodeURIComponent(tx)}`, fetcher);
  // Iris answers 404 until it has seen the burn.
  if (r.status === 404) return null;
  if (r.status !== 200) throw new Error(`Couldn't read this transfer's status (${r.status}).`);
  return r.json;
};

/** The burn to `toDomain` in transaction `tx` on `domain`: pending (`unseen`: Circle has nothing from that transaction yet), signed, or null (it has none to there). */
export async function irisBurnTo(at: Iris, domain: number, tx: string, toDomain: number, fetcher: typeof fetch = fetch): Promise<(IrisMessage & { unseen?: true }) | null> {
  const json = await messages(at, domain, tx, fetcher);
  return json === null ? { status: "pending", unseen: true } : irisMessageFrom(json, toDomain);
}

/** How the burn in transaction `tx` on `fromDomain` stands, up to its delivery. */
export async function irisBurnFrom(at: Iris, fromDomain: number, tx: string, fetcher: typeof fetch = fetch): Promise<IrisOutbound | null> {
  const json = await messages(at, fromDomain, tx, fetcher);
  return json === null ? { status: "pending" } : irisOutboundFrom(json, fromDomain);
}
