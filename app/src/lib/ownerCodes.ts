"use client";

/**
 * Where a Gloam wallet's backup-code secrets are kept for a network whose
 * private account opens from one (Starknet, Stellar): sealed with sealJson
 * under the private balance's data key (lib/noteVault) in localStorage, under
 * the signed-in account's own key (lib/accountSlot), as { [Gloam wallet
 * address]: secret }. A secret is never replaced: the person saved that code,
 * and their private account comes from it. A stored list that can't be opened
 * is set aside, never overwritten. The code itself (lib/solanaRings/gloamRoot
 * backupCodeFor) is made in the browser. A recovery backup carries it sealed
 * (lib/recovery carriesCodes, which says who could open which backup).
 */
import { scopedKey, writableKey } from "./accountSlot";
import { openJson, sealJson } from "./noteVault";
import { CODE_SECRET_BYTES, GloamRootError } from "./solanaRings/gloamRoot";

const OWNER = /^0x[0-9a-f]{40}$/;
/** Fired after a code is kept, so a recovery backup that carries it takes it in. */
export const OWNER_CODES_SAVED_EVENT = "gloam:owner-codes-saved";
/** One kept secret, as the backup carries it: the Gloam wallet and the secret in hex. */
export type OwnerCodeEntry = { owner: string; secret: string };
const SECRET_HEX = new RegExp(`^[0-9a-f]{${CODE_SECRET_BYTES * 2}}$`);

/** The kept secrets in `value`, with anything malformed left out. */
export function parseOwnerCodes(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [owner, secret] of Object.entries(value as Record<string, unknown>)) {
    if (OWNER.test(owner) && typeof secret === "string" && SECRET_HEX.test(secret)) out[owner] = secret;
  }
  return out;
}

const toHex = (b: Uint8Array) => Array.from(b, (v) => v.toString(16).padStart(2, "0")).join("");
const fromHex = (h: string) => new Uint8Array(h.match(/../g)!.map((x) => parseInt(x, 16)));

/** `elsewhere`: a code this wallet already saved for another network, used when none is kept here yet. */
export function ownerCodes(storeKey: string, unreadableKey: string, elsewhere?: (owner: string) => Promise<Uint8Array | null>) {
  async function readAll(): Promise<Record<string, string>> {
    if (typeof window === "undefined") return {};
    const key = scopedKey(storeKey);
    const raw = key ? window.localStorage.getItem(key) : null;
    if (!raw) return {};
    const value = await openJson<unknown>(raw);
    if (value === null) {
      const aside = scopedKey(unreadableKey);
      if (aside && !window.localStorage.getItem(aside)) window.localStorage.setItem(aside, raw);
      return {};
    }
    return parseOwnerCodes(value);
  }

  let writeQueue: Promise<unknown> = Promise.resolve();

  /** The backup-code secret kept here for `owner` (a Gloam wallet's address), or null. */
  async function kept(owner: string): Promise<Uint8Array | null> {
    await writeQueue;
    const hex = (await readAll())[owner.toLowerCase()];
    return hex ? fromHex(hex) : ((await elsewhere?.(owner)) ?? null);
  }

  /** Keep `secret` for `owner`: the secret kept afterwards (this one, or the one kept before, never replaced). */
  function keep(owner: string, secret: Uint8Array): Promise<Uint8Array> {
    const o = owner.toLowerCase();
    if (!OWNER.test(o) || secret.length !== CODE_SECRET_BYTES) return Promise.reject(new Error("Nothing to keep."));
    const run = writeQueue.then(async () => {
      const all = await readAll();
      if (all[o]) return fromHex(all[o]);
      window.localStorage.setItem(writableKey(storeKey), await sealJson({ ...all, [o]: toHex(secret) }));
      window.dispatchEvent(new Event(OWNER_CODES_SAVED_EVENT));
      return secret.slice();
    });
    writeQueue = run.catch(() => undefined);
    return run;
  }

  /**
   * The backup-code secret that opens `owner`'s private account now (a copy:
   * wipe it when done), the way Solana's codeRootFor decides: `secret` null is
   * the one kept here; a code just made here is kept first, never over
   * another; a typed code opens even when another is kept.
   */
  async function rootFor(owner: string, secret: Uint8Array | null, typed = false): Promise<Uint8Array> {
    if (!secret) {
      const root = await kept(owner);
      if (!root) throw new GloamRootError("This browser no longer holds your backup code. Enter it to open your private account.", "badcode");
      // One saved for another network: kept here too, so this account always opens with the code it started with.
      if (elsewhere) (await keep(owner, root)).fill(0);
      return root;
    }
    const now = await keep(owner, secret);
    if (now.length === secret.length && now.every((b, i) => b === secret[i])) return now;
    now.fill(0);
    if (typed) return secret.slice();
    throw new GloamRootError("This browser holds another backup code for this account. Reload the page to open with it.", "badcode");
  }

  /** What a recovery backup carries (lib/recovery carriesCodes). */
  async function forBackup(): Promise<OwnerCodeEntry[]> {
    await writeQueue;
    return Object.entries(await readAll()).map(([owner, secret]) => ({ owner, secret }));
  }

  /** Take in the codes a backup carried, beside (never over) the ones kept here. */
  async function restore(entries: readonly OwnerCodeEntry[] | undefined): Promise<void> {
    if (!Array.isArray(entries)) return;
    const codes = parseOwnerCodes(Object.fromEntries(entries.map((e) => [e?.owner, e?.secret])));
    for (const [owner, secret] of Object.entries(codes)) (await keep(owner, fromHex(secret))).fill(0);
  }

  return { kept, rootFor, forBackup, restore };
}
