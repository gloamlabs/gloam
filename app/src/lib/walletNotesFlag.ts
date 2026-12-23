/**
 * Whether wallet notes are offered (lib/walletNotes): new notes and the Gloam
 * address made from one root, so the root alone can rebuild the private
 * balance. NEXT_PUBLIC_WALLET_NOTES (any case):
 *
 *   unset, or anything else   off. Nothing reads or writes wallet-notes state
 *                             and every note is made as before.
 *   "passkey", "1", "true",   on, with a passkey only. The root is a passkey's
 *   "on" or "yes"             PRF output: no wallet signature is asked for or
 *                             used, and a root made from one earlier is ignored.
 *   "wallet"                  on, with a passkey or the wallet's signature
 *                             (stage 1 as it was first built, for review only:
 *                             that root rests on the wallet's secp256k1 key and
 *                             one phishable signature).
 *
 * No imports, so any page can read it cheaply.
 */
export type WalletNotesMode = "off" | "passkey" | "wallet";

export function walletNotesModeFrom(raw: string | undefined): WalletNotesMode {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "wallet") return "wallet";
  return /^(passkey|1|true|on|yes)$/.test(v) ? "passkey" : "off";
}

export function walletNotesFrom(raw: string | undefined): boolean {
  return walletNotesModeFrom(raw) !== "off";
}

export function walletNotesOn(): boolean {
  return walletNotesFrom(process.env.NEXT_PUBLIC_WALLET_NOTES);
}

/** Whether a wallet's signature may make the root. Off unless the flag is "wallet": passkey only otherwise. */
export function walletNotesSignatureOn(): boolean {
  return walletNotesModeFrom(process.env.NEXT_PUBLIC_WALLET_NOTES) === "wallet";
}
