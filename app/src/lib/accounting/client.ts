/**
 * The browser's side of connecting QuickBooks or Xero (behind
 * NEXT_PUBLIC_ACCOUNTING_CONNECT), and where the books settings are kept.
 *
 * Each Gloam account in this browser has its own random connection key, kept
 * with that account's other local data (lib/accountSlot) and sealed under the
 * same data key as the private balance (lib/noteVault), so the passkey lock
 * covers it (lib/accountScope PRIVATE_KEYS). The server files the connection
 * under a hash of it and needs it to decrypt the tokens, so the connection is
 * this browser's, for this account. Clearing the browser's data loses the key:
 * connect again (the old tokens expire on the server).
 *
 * The same sealed record remembers which runs went to which books (by the
 * books' tag, a hash the server gives), so posting a run again is asked about
 * first.
 */
import { scopedKey, writableKey } from "../accountSlot";
import { postedEntry, withPosted, type Journal, type PostedEntry, type PostedLog } from "../accountingExport";
import { isSealedValue, openJson, sealJson } from "../noteVault";

export const KEY_BASE = "gloam.books.key.v1";
export const SETTINGS_BASE = "gloam.books.settings.v1";

export type BooksProviderId = "quickbooks" | "xero";

export type BooksStatus = {
  provider: BooksProviderId;
  /** Set up on this server. */
  ready: boolean;
  /** `org`: the books' tag (a hash), what posted runs are remembered under. */
  connection: { orgName: string; org: string; env: "sandbox" | "production"; connectedAt: number } | null;
};

/** A failed call, with what the server said about it. */
export class BooksCallError extends Error {
  constructor(
    message: string,
    readonly reconnect = false,
    /** The entry may be in the books after all: check before posting again. */
    readonly maybePosted = false
  ) {
    super(message);
    this.name = "BooksCallError";
  }
}

type Stored = { key: string; posted: PostedLog };
const KEY_SHAPE = /^[A-Za-z0-9_-]{43}$/;

async function readStored(): Promise<Stored | null> {
  let raw: string | null = null;
  try {
    const k = scopedKey(KEY_BASE);
    raw = k ? localStorage.getItem(k) : null;
  } catch {
    return null;
  }
  if (!raw) return null;
  // before it was sealed, the key was kept as it is
  if (!isSealedValue(raw)) return KEY_SHAPE.test(raw) ? { key: raw, posted: {} } : null;
  const v = await openJson<Partial<Stored>>(raw);
  if (!v || typeof v.key !== "string" || !KEY_SHAPE.test(v.key)) return null;
  return { key: v.key, posted: v.posted && typeof v.posted === "object" ? v.posted : {} };
}

let writes: Promise<unknown> = Promise.resolve();
/** Change the record one write at a time. */
function update(fn: (s: Stored | null) => Stored | null): Promise<Stored | null> {
  const run = writes.then(async () => {
    const next = fn(await readStored());
    if (next) localStorage.setItem(writableKey(KEY_BASE), await sealJson(next));
    return next;
  });
  writes = run.catch(() => undefined);
  return run;
}

function newKey(): string {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** This account's connection key, made on first use. */
async function connectionKey(): Promise<string> {
  const s = await update((s) => s ?? { key: newKey(), posted: {} });
  return s!.key;
}

async function readKey(): Promise<string | null> {
  await writes;
  return (await readStored())?.key ?? null;
}

async function call<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`/api/accounting/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    credentials: "same-origin",
  });
  const json = (await res.json().catch(() => null)) as {
    ok?: boolean;
    data?: T;
    error?: { message?: string; reconnect?: boolean; maybePosted?: boolean; org?: string };
  } | null;
  if (!res.ok || !json?.ok) {
    const e = json?.error;
    const err = new BooksCallError(e?.message || "That didn't work. Try again.", Boolean(e?.reconnect), Boolean(e?.maybePosted));
    (err as BooksCallError & { org?: string }).org = typeof e?.org === "string" ? e.org : undefined;
    throw err;
  }
  return json.data as T;
}

/** Connected books; none at all when this account has never connected. */
export async function booksStatus(): Promise<BooksStatus[]> {
  const key = await readKey();
  return (await call<{ providers: BooksStatus[] }>("status", key ? { key } : {})).providers;
}

/** Off to the provider's sign-in; it sends the browser back to Payroll. */
export async function connectBooks(provider: BooksProviderId): Promise<void> {
  const { url } = await call<{ url: string }>("connect", { provider, key: await connectionKey() });
  window.location.assign(url);
}

const logKey = (provider: BooksProviderId, org: string) => `${provider}:${org}`;

/** Whether this run went (or may have gone) to these books from this browser before. */
export async function postedBefore(provider: BooksProviderId, org: string, ref: string): Promise<PostedEntry | null> {
  await writes;
  return postedEntry((await readStored())?.posted, logKey(provider, org), ref);
}

async function remember(provider: BooksProviderId, org: string | undefined, entry: PostedEntry): Promise<void> {
  if (!org || !/^[0-9a-f]{16}$/.test(org)) return;
  await update((s) => (s ? { ...s, posted: withPosted(s.posted, logKey(provider, org), entry) } : s)).catch(() => undefined);
}

/**
 * Post a run's entry. What happened is remembered against the books it went
 * to: posted, or unsure when the provider's answer was unclear.
 */
export async function postToBooks(provider: BooksProviderId, journal: Journal): Promise<{ id: string; note: string; org: string }> {
  const key = await readKey();
  if (!key) throw new BooksCallError("Connect first.", true);
  try {
    const r = await call<{ id: string; note: string; org: string }>("post", { provider, key, journal });
    await remember(provider, r.org, { ref: journal.ref, at: Date.now(), outcome: "posted", id: r.id });
    return r;
  } catch (e) {
    if (e instanceof BooksCallError && e.maybePosted) {
      await remember(provider, (e as BooksCallError & { org?: string }).org, { ref: journal.ref, at: Date.now(), outcome: "unsure" });
    }
    throw e;
  }
}

export async function disconnectBooks(provider: BooksProviderId): Promise<void> {
  const key = await readKey();
  if (!key) return;
  await call("disconnect", { provider, key });
}

/** The books settings this account saved (accounts, detail, dates), as JSON, or null. */
export function loadBooksSettingsRaw(): string | null {
  try {
    const k = scopedKey(SETTINGS_BASE);
    return k ? localStorage.getItem(k) : null;
  } catch {
    return null;
  }
}

export function saveBooksSettingsRaw(json: string) {
  try {
    localStorage.setItem(writableKey(SETTINGS_BASE), json);
  } catch {
    // signed out, or storage full: the settings just aren't kept
  }
}
