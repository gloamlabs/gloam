/**
 * What a screen says of a balance before it has been read, or when it couldn't be: never that it
 * is empty, and never to send money first. Checked by scripts/selftest-balance-words.mts.
 */
export const BALANCE_UNREAD = "Your balance couldn't be read just now. Your money is safe.";
export const BALANCE_READING = "Reading your private balance.";

/** The line under a private balance on Vault. `failed`: the last read did, and none is running. */
export function privateNote(s: { read: boolean; failed: boolean; has: boolean }): string {
  if (s.has) return "Read and decrypted on this device.";
  if (s.read) return "Nothing here yet. Only you will see this number.";
  return s.failed ? BALANCE_UNREAD : BALANCE_READING;
}

/** The next step while there is nothing to go by yet: none. */
export const nextUnread = (failed: boolean) => ({ text: failed ? BALANCE_UNREAD : "Reading your balances\u2026", action: null });
