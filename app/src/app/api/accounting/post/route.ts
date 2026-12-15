/**
 * POST /api/accounting/post  { key, provider, journal }
 *
 * Posts a paid run's journal entry, built in the browser, to the connected
 * QuickBooks company or Xero organisation. Behind NEXT_PUBLIC_ACCOUNTING_CONNECT.
 * The entry is checked, passed through and dropped: its lines are never
 * stored or logged (lib/accounting/post). The reply names the books by a tag
 * (a hash), so the browser can remember what it posted where.
 */
import { ProviderError, isBooksProvider, providerName } from "@/lib/accounting/providers";
import { fail, failureOf, jsonBody, ok, rateLimited, refusedRequest, switchedOff } from "@/lib/accounting/http";
import { openSession, orgTag, postJournal, readJournal } from "@/lib/accounting/post";
import { isConnectionKey } from "@/lib/accounting/vault";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  const off = switchedOff();
  if (off) return off;
  const refused = refusedRequest(req);
  if (refused) return refused;
  const limited = await rateLimited(req, "books-post", 20);
  if (limited) return limited;
  const body = await jsonBody(req);
  const provider = body?.provider;
  if (!isBooksProvider(provider) || !isConnectionKey(body?.key)) return fail(400, "Send a provider and a connection key.");
  const journal = readJournal(body.journal);
  if ("error" in journal) return fail(400, journal.error);
  try {
    const s = await openSession(body.key, provider);
    if (!s) return fail(409, `Not connected to ${providerName(provider)}. Connect it, then post again.`, { reconnect: true });
    // the browser files what it posted under the books it went to
    const org = orgTag(s.conn);
    try {
      return ok({ ...(await postJournal(s, journal)), org });
    } catch (e) {
      if (e instanceof ProviderError && e.maybePosted) return fail(502, e.message, { maybePosted: true, org });
      throw e;
    }
  } catch (e) {
    return failureOf(e);
  }
}
