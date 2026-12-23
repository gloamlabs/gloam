import { getAddress, isAddress, zeroAddress } from "viem";
import { starknetAddressText } from "./starknetPrivacy/payroll";
import { privateAddress, publicAddress } from "./stellarPrivate/address";
import { sealedList, type RunCipher, type RunStorage } from "./starknetPrivacy/payrollStore";

/** How an address is written. A private Stellar address looks nothing like a public one, so it is a family of its own. */
export type RecipientFamily = "evm" | "solana" | "starknet" | "stellar" | "stellar-private";
export type CashOutReceipt = { id: string; createdAt: number; to: string };

/** The address written one way, so the same one is the same text; null when it isn't one of that family's. */
export function normalizedRecipient(family: RecipientFamily, to: string) {
  if (typeof to !== "string") return null;
  if (family === "evm") return isAddress(to) && to !== zeroAddress ? getAddress(to) : null;
  if (family === "solana") return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(to) && to !== "1".repeat(32) ? to : null;
  if (family === "stellar") return publicAddress(to);
  if (family === "stellar-private") return privateAddress(to);
  const addr = starknetAddressText(to);
  return addr && "0x" + addr.slice(2).padStart(64, "0");
}

function valid(v: unknown): v is CashOutReceipt {
  const row = v as CashOutReceipt | null;
  return !!row && typeof row.id === "string" && !!row.id && typeof row.to === "string" &&
    Number.isSafeInteger(row.createdAt) && row.createdAt > 0;
}

// Never persist a plaintext fallback. Bind the encrypted list to the wallet and
// network too, so moving a sealed blob to another storage slot cannot seed it.
export function recipientStore(key: string, cipher: RunCipher, storage?: RunStorage) {
  return sealedList({
    key, cipher, storage, domain: key + "\n", isItem: valid, keep: () => false, keepOthers: 100,
  });
}

export function frequentRecipients(family: RecipientFamily, rows: CashOutReceipt[], own: string) {
  const self = normalizedRecipient(family, own);
  const seen = new Set<string>();
  const totals = new Map<string, { to: string; count: number; latest: number }>();
  for (const row of rows) {
    if (!valid(row) || seen.has(row.id)) continue;
    const to = normalizedRecipient(family, row.to);
    if (!to || to === self) continue;
    seen.add(row.id);
    const prior = totals.get(to);
    totals.set(to, { to, count: (prior?.count ?? 0) + 1, latest: Math.max(prior?.latest ?? 0, row.createdAt) });
  }
  return [...totals.values()].sort((a, b) => b.count - a.count || b.latest - a.latest).slice(0, 5);
}
