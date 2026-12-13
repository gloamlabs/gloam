/**
 * Posting a paid run's journal entry to QuickBooks Online or Xero. Server only.
 *
 * The browser builds the entry from the run it holds (lib/accountingExport)
 * and sends it with its connection key. The server checks it, refreshes the
 * access token if it needs to, checks the books are kept in the entry's
 * currency (nothing is converted), and passes it on. The lines are never
 * stored or logged: only the connection is kept (lib/accounting/vault).
 *
 * QuickBooks gets a journal entry, with each account found by its full name.
 * Xero gets a draft manual journal, for the person to look over and post.
 *
 * Posting twice is guarded three ways. The posting call carries a key made
 * from the run's reference and the entry's content (QuickBooks' requestid,
 * Xero's Idempotency-Key), so a retry of the same entry is answered with the
 * first result instead of a second entry. A posting call that times out or
 * gets an unclear answer says the entry may be in the books and to check
 * before posting again (never "nothing was posted"). And the browser remembers
 * what it posted to each connection and asks before posting a run again
 * (lib/accounting/client).
 *
 * Refreshing the access token spends the refresh token (both providers rotate
 * it), so one refresh runs at a time per connection (lib/accounting/vault's
 * lock); a post that waited reads the connection again and uses the new
 * tokens. A refresh token the provider refuses drops the connection only if
 * it is still the stored one.
 */
import "server-only";
import { createHash } from "crypto";
import type { Journal, JournalLine } from "../accountingExport";
import { JOURNAL_MAX_LINES } from "../accountingExport";
import {
  ProviderError,
  XERO_API,
  booksNow,
  providerConfig,
  providerFetch,
  refreshTokens,
  type BooksProvider,
  type ProviderConfig,
} from "./providers";
import { BooksSetupError, deleteConnection, loadConnection, saveConnection, takeRefreshLock, type Connection } from "./vault";

// ------------------------------------------------------------------ the entry

const AMOUNT = /^\d{1,12}\.\d{2}$/;
const cents = (a: string) => BigInt(a.replace(".", ""));
const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max) : "");

/** The entry the browser sent, checked: a balanced journal, or why not. */
export function readJournal(v: unknown): Journal | { error: string } {
  const j = v as Partial<Journal> | null;
  if (!j || typeof j !== "object") return { error: "No journal entry." };
  const ref = typeof j.ref === "string" && /^[A-Za-z0-9-]{1,21}$/.test(j.ref) ? j.ref : null;
  const date = typeof j.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(j.date) && !Number.isNaN(Date.parse(j.date)) ? j.date : null;
  const currency = j.currency === "USD" || j.currency === "EUR" ? j.currency : null;
  const narration = text(j.narration, 255);
  if (!ref || !date || !currency || !narration) return { error: "The journal entry is missing its reference, date, currency or narration." };
  if (!Array.isArray(j.lines) || j.lines.length < 2 || j.lines.length > JOURNAL_MAX_LINES) {
    return { error: `A journal entry has 2 to ${JOURNAL_MAX_LINES} lines.` };
  }
  const lines: JournalLine[] = [];
  let debit = 0n;
  let credit = 0n;
  for (const raw of j.lines as unknown[]) {
    const l = raw as Partial<JournalLine> | null;
    const account = text(l?.account, 100);
    const side = l?.side === "debit" || l?.side === "credit" ? l.side : null;
    const amount = typeof l?.amount === "string" && AMOUNT.test(l.amount) ? l.amount : null;
    if (!account || !side || !amount || cents(amount) === 0n) return { error: "Every line needs an account, a side and an amount above 0." };
    if (side === "debit") debit += cents(amount);
    else credit += cents(amount);
    lines.push({ account, side, amount, description: text(l?.description, 4000) });
  }
  if (debit !== credit) return { error: "The debits and credits don't balance." };
  if (!debit) return { error: "The journal entry is for 0." };
  const people = Number.isSafeInteger(j.people) && j.people! > 0 ? j.people! : lines.length - 1;
  return { ref, date, narration, currency, lines, people, rounded: Boolean(j.rounded) };
}

/**
 * The key a posting call carries, the same for every retry of the same entry:
 * the reference and a hash of what is posted. At most 50 characters
 * (QuickBooks' requestid limit).
 */
export function idempotencyKey(j: Journal): string {
  const content = JSON.stringify([j.ref, j.date, j.currency, j.narration, j.lines.map((l) => [l.account, l.side, l.amount, l.description])]);
  return `${j.ref}-${createHash("sha256").update(content).digest("hex").slice(0, 24)}`;
}

/** The books a connection points at, without naming them: what the browser files its posted runs under. */
export function orgTag(c: Pick<Connection, "provider" | "org">): string {
  return createHash("sha256").update(`gloam-books-org\0${c.provider}\0${c.org}`).digest("hex").slice(0, 16);
}

// ------------------------------------------------------------------ the connection

/** Refresh this long before the access token runs out. */
const EARLY_MS = 60_000;

export type Session = { config: ProviderConfig; conn: Connection; clientKey: string };

/** The connection, with an access token that works now. Null when there is none. */
export async function openSession(clientKey: string, provider: BooksProvider): Promise<Session | null> {
  const config = providerConfig(provider);
  if (!config) throw new BooksSetupError(`${provider === "quickbooks" ? "QuickBooks" : "Xero"} isn't set up on this server.`);
  const conn = await loadConnection(clientKey, provider);
  if (!conn) return null;
  const s = { config, conn, clientKey };
  if (conn.accessUntil - EARLY_MS <= booksNow()) await refresh(s);
  return s;
}

/** How a post waits for another one's refresh: tries, and the pause between them. */
let lockTries = 40;
let lockPauseMs = 200;
/** Self-test: a shorter wait. */
export function setRefreshWait(tries: number, pauseMs: number) {
  lockTries = tries;
  lockPauseMs = pauseMs;
}
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The stored connection moved on from the one this session holds: someone else refreshed it. */
const movedOn = (stored: Connection, held: Connection) => stored.refresh !== held.refresh || stored.access !== held.access;

/**
 * A new access token (and refresh token: both providers rotate it), saved over
 * the old. One refresh at a time per connection: a post that finds another
 * refreshing waits, then uses what that one saved.
 */
export async function refresh(s: Session): Promise<void> {
  const provider = s.conn.provider;
  const name = provider === "quickbooks" ? "QuickBooks" : "Xero";
  let release: (() => Promise<void>) | null = null;
  for (let i = 0; i < lockTries && !release; i++) {
    release = await takeRefreshLock(s.clientKey, provider);
    if (release) break;
    await pause(lockPauseMs);
    const stored = await loadConnection(s.clientKey, provider);
    if (!stored) throw new ProviderError(`Not connected to ${name}. Connect it, then post again.`, true);
    if (movedOn(stored, s.conn)) {
      s.conn = stored;
      return;
    }
  }
  if (!release) throw new ProviderError(`${name} is busy with another post from this account. Try again in a moment.`);
  try {
    // read again under the lock: a refresh that finished just before it was taken counts
    const stored = await loadConnection(s.clientKey, provider);
    if (!stored) throw new ProviderError(`Not connected to ${name}. Connect it, then post again.`, true);
    if (movedOn(stored, s.conn)) {
      s.conn = stored;
      return;
    }
    const spent = stored.refresh;
    try {
      const t = await refreshTokens(s.config, spent);
      s.conn = { ...stored, access: t.access, refresh: t.refresh, accessUntil: t.accessUntil, refreshedAt: booksNow() };
      await saveConnection(s.clientKey, s.conn);
    } catch (e) {
      // a refresh token the provider no longer takes is useless: drop it, so the app offers to connect
      // again, but only while it is still the stored one (a refresh elsewhere may have replaced it)
      if (e instanceof ProviderError && e.reconnect) {
        const now = await loadConnection(s.clientKey, provider).catch(() => null);
        if (now && now.refresh === spent) await deleteConnection(s.clientKey, provider);
      }
      throw e;
    }
  } finally {
    await release();
  }
}

/**
 * A call with the access token; on a 401, one refresh and one retry. A call
 * that goes unanswered says nothing was posted, unless it is the posting call
 * itself (`maybe`: what to say then).
 */
async function api(s: Session, url: string, init: RequestInit = {}, maybe?: string): Promise<Response> {
  const go = () =>
    providerFetch(url, {
      ...init,
      headers: {
        Accept: "application/json",
        Authorization: `Bearer ${s.conn.access}`,
        ...(s.conn.provider === "xero" ? { "xero-tenant-id": s.conn.org } : {}),
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers as Record<string, string> | undefined),
      },
    });
  const name = s.conn.provider === "quickbooks" ? "QuickBooks" : "Xero";
  let res: Response;
  try {
    res = await go();
  } catch {
    throw maybe ? new ProviderError(maybe, false, true) : new ProviderError(`${name} didn't answer. Nothing was posted.`);
  }
  // a 401 is a refusal: nothing was posted, so one retry with a fresh token is safe
  if (res.status !== 401) return res;
  await refresh(s);
  try {
    return await go();
  } catch {
    throw maybe ? new ProviderError(maybe, false, true) : new ProviderError(`${name} didn't answer. Nothing was posted.`);
  }
}

/** A refusal is a 4xx with an answer we can read; anything else from the posting call is unclear. */
const unclear = (res: Response, body: unknown) => res.status >= 500 || res.status === 408 || res.status === 429 || body === null;

// ------------------------------------------------------------------ QuickBooks

type QboFault = { Fault?: { Error?: { Message?: string; Detail?: string }[] } };

function qboError(body: unknown, fallback: string): string {
  const e = (body as QboFault | null)?.Fault?.Error?.[0];
  const said = (e?.Detail || e?.Message || "").trim();
  return said ? `QuickBooks said: ${said.slice(0, 200)}` : fallback;
}

/** A name inside a QuickBooks query: backslash and quote escaped. */
const qboQuoted = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

async function postToQuickBooks(s: Session, j: Journal): Promise<{ id: string; note: string }> {
  const base = `${s.config.apiBase}/v3/company/${encodeURIComponent(s.conn.org)}`;
  const prefs = await api(s, `${base}/preferences?minorversion=75`);
  const pb = (await prefs.json().catch(() => null)) as { Preferences?: { CurrencyPrefs?: { HomeCurrency?: { value?: string } } } } | null;
  if (!prefs.ok) throw new ProviderError(qboError(pb, "QuickBooks didn't share the company's currency. Nothing was posted."));
  const home = pb?.Preferences?.CurrencyPrefs?.HomeCurrency?.value?.toUpperCase();
  if (home && home !== j.currency) {
    throw new ProviderError(`This QuickBooks company keeps its books in ${home}, and this run is in ${j.currency}. Nothing was posted or converted.`);
  }

  // each account by its full name ("Parent:Sub"), as the file import finds them
  const ids = new Map<string, string>();
  for (const name of new Set(j.lines.map((l) => l.account))) {
    const q = `select * from Account where FullyQualifiedName = ${qboQuoted(name)}`;
    const res = await api(s, `${base}/query?query=${encodeURIComponent(q)}&minorversion=75`);
    const body = (await res.json().catch(() => null)) as { QueryResponse?: { Account?: { Id?: string }[] } } | null;
    if (!res.ok) throw new ProviderError(qboError(body, "QuickBooks didn't answer the account lookup. Nothing was posted."));
    const id = body?.QueryResponse?.Account?.[0]?.Id;
    if (!id) throw new ProviderError(`QuickBooks has no account named "${name}". Add it there, or change the name here. Nothing was posted.`);
    ids.set(name, id);
  }

  const entry = {
    DocNumber: j.ref,
    TxnDate: j.date,
    PrivateNote: j.narration,
    Line: j.lines.map((l) => ({
      DetailType: "JournalEntryLineDetail",
      Amount: Number(l.amount),
      Description: l.description,
      JournalEntryLineDetail: { PostingType: l.side === "debit" ? "Debit" : "Credit", AccountRef: { value: ids.get(l.account)! } },
    })),
  };
  const maybe = `QuickBooks didn't answer clearly, so journal entry ${j.ref} may be in the books. Check QuickBooks before you post it again.`;
  const url = `${base}/journalentry?requestid=${encodeURIComponent(idempotencyKey(j))}&minorversion=75`;
  const res = await api(s, url, { method: "POST", body: JSON.stringify(entry) }, maybe);
  const body = (await res.json().catch(() => null)) as ({ JournalEntry?: { Id?: string } } & QboFault) | null;
  const id = body?.JournalEntry?.Id;
  if (res.ok && id) return { id, note: `Posted to QuickBooks as journal entry ${j.ref}.` };
  if (res.ok || unclear(res, body)) throw new ProviderError(maybe, false, true);
  throw new ProviderError(qboError(body, "QuickBooks didn't take the journal entry. Nothing was posted."));
}

// ------------------------------------------------------------------ Xero

function xeroError(body: unknown, fallback: string): string {
  const b = body as { Message?: string; Elements?: { ValidationErrors?: { Message?: string }[] }[] } | null;
  const said = (b?.Elements?.[0]?.ValidationErrors?.[0]?.Message || b?.Message || "").trim();
  return said ? `Xero said: ${said.slice(0, 200)}` : fallback;
}

async function postToXero(s: Session, j: Journal): Promise<{ id: string; note: string }> {
  const org = await api(s, `${XERO_API}/api.xro/2.0/Organisation`);
  const ob = (await org.json().catch(() => null)) as { Organisations?: { BaseCurrency?: string }[] } | null;
  if (!org.ok) throw new ProviderError(xeroError(ob, "Xero didn't share the organisation's currency. Nothing was posted."));
  const base = ob?.Organisations?.[0]?.BaseCurrency?.toUpperCase();
  if (base && base !== j.currency) {
    throw new ProviderError(`This Xero organisation keeps its books in ${base}, and this run is in ${j.currency}. Nothing was posted or converted.`);
  }
  const journal = {
    ManualJournals: [
      {
        Narration: j.narration,
        Date: j.date,
        Status: "DRAFT",
        LineAmountTypes: "NoTax",
        JournalLines: j.lines.map((l) => ({
          LineAmount: Number(l.side === "debit" ? l.amount : `-${l.amount}`),
          AccountCode: l.account,
          Description: l.description,
        })),
      },
    ],
  };
  const maybe = `Xero didn't answer clearly, so this run may be saved there as a draft manual journal (${j.ref}). Check Xero before you post it again.`;
  const res = await api(
    s,
    `${XERO_API}/api.xro/2.0/ManualJournals`,
    { method: "PUT", body: JSON.stringify(journal), headers: { "Idempotency-Key": idempotencyKey(j) } },
    maybe
  );
  const body = (await res.json().catch(() => null)) as { ManualJournals?: { ManualJournalID?: string }[] } | null;
  const id = body?.ManualJournals?.[0]?.ManualJournalID;
  if (res.ok && id) return { id, note: "Saved in Xero as a draft manual journal. Look it over and post it there." };
  if (res.ok || unclear(res, body)) throw new ProviderError(maybe, false, true);
  throw new ProviderError(xeroError(body, "Xero didn't take the manual journal. Nothing was posted."));
}

export async function postJournal(s: Session, j: Journal): Promise<{ id: string; note: string }> {
  return s.conn.provider === "quickbooks" ? postToQuickBooks(s, j) : postToXero(s, j);
}
