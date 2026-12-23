/**
 * Staying open on Stellar on this device, the way Solana and Starknet do
 * (lib/starknetPrivacy/keep): the open private account's 32-byte seed (./account, never the
 * wallet's signature or the Gloam wallet's root, which would open every account), sealed with
 * AES-GCM under a non-extractable key made for it, both in IndexedDB. The record is bound to its
 * network, main wallet and account index, so one moved to another wallet fails to open, and it
 * ends KEEP_DAYS after it was last opened. Signing out removes every one.
 *
 * It keeps the account from a storage dump or a backup. It does not keep it from code running on
 * the page itself, the same as the open account in memory.
 * Checked by scripts/selftest-stellar-relay.mts.
 */
import type { StellarNetwork } from "../stellarNet";

export const KEEP_DAYS = 30;
const KEEP_MS = KEEP_DAYS * 24 * 60 * 60 * 1000;
const DB_NAME = "gloam-stellar-keep";
const STORE = "keep";
/** The list of kept slots, so signing out finds every one. */
const SLOTS_ID = "slots";

/** What keeps the sealed account: IndexedDB in the browser, a Map in tests. */
export type KeepDb = {
  get(id: string): Promise<unknown>;
  put(id: string, value: unknown): Promise<void>;
  del(id: string): Promise<void>;
};

/** Whose account a record is: its network, the main wallet that opens it, and its index. */
export type KeepSlot = { network: StellarNetwork; owner: string; index: number };
type Kept = { v: 1; slot: string; expires: number; iv: Uint8Array; data: ArrayBuffer; key: CryptoKey };

/** An EVM wallet in lower case, or a Stellar one (its capitals count). */
function slotOf(s: KeepSlot): string {
  const owner = /^0x[0-9a-fA-F]{40}$/.test(s.owner) ? s.owner.toLowerCase() : s.owner;
  if (!/^(0x[0-9a-f]{40}|G[A-Z2-7]{55})$/.test(owner)) throw new Error("Nothing to keep.");
  return `${s.network}:${owner}:${s.index}`;
}
const scope = (slot: string) => new TextEncoder().encode("gloam/stellar-keep/v1:" + slot) as Uint8Array<ArrayBuffer>;

async function slots(db: KeepDb): Promise<string[]> {
  const v = await db.get(SLOTS_ID).catch(() => null);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

/** Keep the open account's seed on this device for KEEP_DAYS, replacing what this wallet's slot held. */
export async function keepStellarAccount(db: KeepDb, input: KeepSlot & { seed: Uint8Array; now?: number }): Promise<void> {
  const slot = slotOf(input);
  if (input.seed.length !== 32) throw new Error("Nothing to keep.");
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: scope(slot) }, key, new Uint8Array(input.seed));
  // Listed first, so a sign out always finds it.
  const list = await slots(db);
  if (!list.includes(slot)) await db.put(SLOTS_ID, [...list, slot]);
  const kept: Kept = { v: 1, slot, expires: (input.now ?? Date.now()) + KEEP_MS, iv, data, key };
  await db.put("account:" + slot, kept);
}

/** The kept seed of this wallet's account, or null: none kept, ended, or unreadable (those two are removed). */
export async function keptStellarAccount(db: KeepDb, input: KeepSlot & { now?: number }): Promise<Uint8Array | null> {
  const slot = slotOf(input);
  const kept = (await db.get("account:" + slot).catch(() => null)) as Kept | null | undefined;
  if (!kept) return null;
  const now = input.now ?? Date.now();
  if (kept.v === 1 && kept.slot === slot && kept.expires > now && kept.expires <= now + KEEP_MS) {
    try {
      const seed = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(kept.iv), additionalData: scope(slot) }, kept.key, kept.data));
      if (seed.length === 32) return seed;
      seed.fill(0);
    } catch {
      /* changed, or from another key */
    }
  }
  await db.del("account:" + slot).catch(() => {});
  return null;
}

/** Remove a kept account: `slot`'s only, or with no slot every one kept on this device (signing out). */
export async function forgetStellarAccount(db: KeepDb, slot?: KeepSlot): Promise<void> {
  const list = await slots(db);
  const gone = slot ? [slotOf(slot)] : list;
  for (const s of gone) await db.del("account:" + s);
  const left = list.filter((s) => !gone.includes(s));
  if (left.length) await db.put(SLOTS_ID, left);
  else await db.del(SLOTS_ID);
}

function run<T>(mode: IDBTransactionMode, fn: (store: IDBObjectStore) => IDBRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      const fail = () => { db.close(); reject(tx.error); };
      tx.oncomplete = () => { db.close(); resolve(req.result as T); };
      tx.onerror = fail;
      tx.onabort = fail;
    };
  });
}

/** The browser's IndexedDB as a KeepDb, or null where there is none (the server, some private modes). */
export function stellarKeepDb(): KeepDb | null {
  if (typeof indexedDB === "undefined") return null;
  return {
    get: (id) => run<unknown>("readonly", (s) => s.get(id)),
    put: (id, value) => run<unknown>("readwrite", (s) => s.put(value, id)).then(() => {}),
    del: (id) => run<unknown>("readwrite", (s) => s.delete(id)).then(() => {}),
  };
}
