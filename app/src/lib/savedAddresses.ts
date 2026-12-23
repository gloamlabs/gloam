/**
 * Wallet addresses saved with a name, to send to again.
 *
 * Each belongs to one kind and is only ever offered for that kind: a private
 * account is never offered for a cash out, nor an Ethereum address on
 * Starknet, where the money would be lost.
 *
 * Kept for the signed-in account in this browser, sealed under its data key
 * (lib/noteVault) as its notes are: who someone pays is as private as what
 * they hold. The recovery backup carries them, sealed too, when it is on
 * (lib/recovery): a restore adds the ones this browser lacks, never one it
 * removed. With no account bound there is no store, and nothing is offered to
 * save.
 */
import { isAddress } from "viem";
import { accountShown, scopedKey } from "./accountSlot";
import { normalizedRecipient, type RecipientFamily } from "./cashOutRecipients";
import { openJsonStrict, sealJson } from "./noteVault";
import { sealedList, type RunCipher, type RunStorage } from "./starknetPrivacy/payrollStore";

/** A public address to cash out to, or a private account to pay on Solana, Starknet or Stellar. */
export type AddressKind = RecipientFamily | "solana-private" | "starknet-private";
const KINDS: readonly AddressKind[] = ["evm", "solana", "starknet", "stellar", "solana-private", "starknet-private", "stellar-private"];

export type SavedAddress = { id: string; kind: AddressKind; to: string; name: string; createdAt: number };

export const MAX_SAVED = 50;
export const MAX_NAME = 24;

export const familyOf = (kind: AddressKind) => (kind === "stellar-private" ? kind : kind.replace("-private", "")) as RecipientFamily;

/** Where what tells an address from another begins: they all start "0x" on Ethereum and Starknet, "G" on Stellar, and "gst1.B" or "gs1.B" for a private one there. */
const startOf = (kind: AddressKind, to: string) =>
  kind === "stellar-private" ? to.indexOf(".") + 2 : ({ evm: 2, starknet: 2, solana: 0, stellar: 1, "stellar-private": 0 } as const)[familyOf(kind)];

/** The address by its ends, as a chip shows it: always the characters `lookAlike` compares. */
export const shortAddress = (kind: AddressKind, to: string) => `${to.slice(0, kind === "stellar-private" ? startOf(kind, to) + 4 : 6)}…${to.slice(-4)}`;

/** The address written one way, so the same one is the same text; null when it isn't an address of that kind. */
export function savedAddressText(kind: AddressKind, text: string): string | null {
  const t = typeof text === "string" ? text.trim() : "";
  // An address that fits in 20 bytes is an Ethereum one in the wrong place: no Starknet account is there.
  if (familyOf(kind) === "starknet" && /^0x[0-9a-fA-F]{1,64}$/.test(t) && BigInt(t) < 1n << 160n) return null;
  // Upper and lower case mixed the wrong way is a mistyped address.
  if (kind === "evm" && !isAddress(t)) return null;
  return normalizedRecipient(familyOf(kind), t);
}

const idOf = (kind: AddressKind, to: string) => `${kind}:${to}`;

function isSaved(v: unknown): v is SavedAddress {
  const r = v as Partial<SavedAddress> | null;
  if (!r || typeof r.name !== "string" || !cleanName(r.name) || typeof r.to !== "string") return false;
  const kind = KINDS.find((k) => k === r.kind);
  return Boolean(kind) && savedAddressText(kind!, r.to) === r.to && r.id === idOf(kind!, r.to) && Number.isSafeInteger(r.createdAt);
}

export const cleanName = (name: string) => name.replace(/\s+/g, " ").trim();

/** Why a name can't be used for this address, in words, or null. */
export function nameProblem(name: string, saved: readonly SavedAddress[], kind: AddressKind, to: string): string | null {
  const n = cleanName(name);
  if (!n) return "Give it a name.";
  if (n.length > MAX_NAME) return `Keep it to ${MAX_NAME} characters.`;
  if (saved.some((s) => s.kind === kind && s.to !== to && s.name.toLowerCase() === n.toLowerCase())) return "You already use that name for another address.";
  return null;
}

export function savedAddressStore(key: string, cipher: RunCipher, storage?: RunStorage) {
  const list = sealedList<SavedAddress>({ key, cipher, storage, domain: `${key}\n`, isItem: isSaved, keep: () => true });
  return {
    load: list.load,
    /** Rejects with why, in words. Saving an address again renames it. */
    async save(kind: AddressKind, text: string, name: string, now = Date.now()): Promise<void> {
      const to = savedAddressText(kind, text);
      if (!to) throw new Error("That address doesn't check out. Copy it again.");
      const all = await list.load();
      const wrong = nameProblem(name, all, kind, to);
      if (wrong) throw new Error(wrong);
      const id = idOf(kind, to);
      if (all.length >= MAX_SAVED && !all.some((s) => s.id === id)) throw new Error(`You can save ${MAX_SAVED} addresses. Remove one first.`);
      await list.save({ id, kind, to, name: cleanName(name), createdAt: now });
    },
    remove: (saved: SavedAddress) => list.remove(saved.id),
  };
}

/** Fired after the list changes, so a recovery backup takes it in. */
export const ADDRESSES_SAVED_EVENT = "gloam:addresses-saved";
const CIPHER: RunCipher = { seal: sealJson, open: openJsonStrict<string> };
const KEY = "gloam.saved-addresses.v1";

/** What was removed here, and when: a backup that still has it doesn't bring it back. */
type Removed = { id: string; createdAt: number };
const isRemoved = (v: unknown): v is Removed => typeof (v as Removed | null)?.id === "string" && Number.isSafeInteger((v as Removed).createdAt);
const removedList = (key: string) =>
  sealedList<Removed>({ key: `${key}.removed`, cipher: CIPHER, domain: `${key}.removed\n`, isItem: isRemoved, keep: () => false, keepOthers: 100 });

/** The signed-in account's saved addresses, or null while there is no account. */
export function savedAddresses() {
  const key = accountShown() ? scopedKey(KEY) : null;
  if (!key) return null;
  const store = savedAddressStore(key, CIPHER);
  const changed = () => void window.dispatchEvent(new Event(ADDRESSES_SAVED_EVENT));
  return {
    load: store.load,
    save: (...what: Parameters<typeof store.save>) => store.save(...what).then(changed),
    remove: async (saved: SavedAddress) => {
      await removedList(key).save({ id: saved.id, createdAt: Date.now() }).catch(() => {});
      await store.remove(saved);
      changed();
    },
  };
}

/** What the recovery backup carries. */
export async function addressesForBackup(): Promise<SavedAddress[]> {
  const key = typeof window === "undefined" ? null : scopedKey(KEY);
  return key ? savedAddressStore(key, CIPHER).load() : [];
}

/** Take in the addresses a backup carried: never over one here, one removed here since, or past the most kept. */
export async function restoreAddresses(entries: readonly unknown[] | undefined): Promise<void> {
  const key = typeof window === "undefined" ? null : scopedKey(KEY);
  if (!key || !Array.isArray(entries) || !entries.length) return;
  const store = savedAddressStore(key, CIPHER);
  const removed = new Map((await removedList(key).load()).map((r) => [r.id, r.createdAt]));
  for (const e of [...entries].reverse()) {
    if (!isSaved(e) || (removed.get(e.id) ?? 0) >= e.createdAt) continue;
    const here = await store.load();
    if (here.some((s) => s.id === e.id)) continue;
    // The same name on another address here: this one gets a number, so the two can't be mixed up.
    let name = e.name;
    for (let i = 2; nameProblem(name, here, e.kind, e.to) && i < 99; i++) name = `${e.name.slice(0, MAX_NAME - 3)} ${i}`;
    await store.save(e.kind, e.to, name, e.createdAt).catch(() => {});
  }
}

/**
 * An address that shows the same start and end as one you know but isn't it:
 * how a made-up address passes for a real one. The one it looks like, or null.
 */
export function lookAlike(kind: AddressKind, text: string, known: readonly string[]): string | null {
  const to = savedAddressText(kind, text);
  if (!to) return null;
  const at = startOf(kind, to);
  const ends = (a: string) => `${a.slice(at, at + 4)}${a.slice(-4)}`.toLowerCase();
  const near = known.map((k) => savedAddressText(kind, k));
  if (near.includes(to)) return null;
  return near.find((a): a is string => a !== null && ends(a) === ends(to)) ?? null;
}
