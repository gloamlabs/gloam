/**
 * A sealed list of records this browser keeps for one private account and vault: who it paid
 * (activity.ts), its claim links (sentLinks.ts), an add still on its way (pendingAdd.ts). Each list
 * has a key only that account derives (keys.ts localKey) and a domain of its own, and is written by
 * the store Starknet's lists use (starknetPrivacy/payrollStore sealedList): one tab at a time, and a
 * write resolves only once it reads back. Nothing here is sent anywhere.
 */
import { runCipher, sealedList, type RunStorage } from "../starknetPrivacy/payrollStore";
import type { Keys } from "./keys";

export type ListAccount = Pick<Keys, "tag" | "localKey" | "vault">;

/** What names an account here: the check its private address ends with, as a number (payrollStore.ts does the same). */
export const accountId = (keys: Pick<Keys, "tag">) => "0x" + keys.tag.slice(keys.tag.lastIndexOf(".") + 1);

export async function localList<T extends { id: string; createdAt: number }>(
  keys: ListAccount,
  o: { name: string; isItem: (v: unknown) => v is T; keep?: (v: T) => boolean; keepOthers: number; storage?: RunStorage }
) {
  const domain = `gloam/stellar-${o.name}/v1\n`;
  const id = accountId(keys);
  const secret = keys.localKey(o.name);
  const cipher = await runCipher(BigInt("0x" + Array.from(secret, (b) => b.toString(16).padStart(2, "0")).join("")), id, domain);
  secret.fill(0);
  return sealedList<T>({
    // One list per vault: what one vault's records name means nothing on another.
    key: `gloam:stellar-${o.name}:v1:${keys.vault.network}:${keys.vault.contract.slice(0, 8)}:${id.slice(2)}`,
    cipher,
    domain,
    isItem: o.isItem,
    keep: o.keep ?? (() => false),
    keepOthers: o.keepOthers,
    ...(o.storage ? { storage: o.storage } : {}),
  });
}
