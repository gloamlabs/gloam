/** What the screens need from sign-in, the same whether it is real or the sample. */
export type AuthApi = {
  createView?: () => ReturnType<typeof import('@/lib/savedBalance').createViewRequest>;
  readBalance?: (signal: AbortSignal) => Promise<import('@/lib/savedBalance').SavedBalance | null>;
  stellar?: import('@/lib/stellarAccess').StellarAccess;
  /** True when this build talks to Turnkey. */
  live: boolean;
  /** Sends a six-digit code to the email. */
  startEmail: (email: string) => Promise<void>;
  /** Checks the code, signs in (or signs up), and makes sure there is a Gloam wallet. */
  finishEmail: (code: string) => Promise<void>;
  retryWallet?: () => Promise<void>;
  apple: () => Promise<void>;
  google: () => Promise<void>;
  signOut: () => Promise<void>;
  /** The Gloam wallet's address, once signed in. */
  address: string | null;
  /** The Gloam wallet's Solana address, the one gloam.trade makes in it, or null while it has none. A code there is filed under it (money/chains/codesBackup). */
  solanaAddress?: string | null;
  /** Adds that address to the Gloam wallet, as gloam.trade does. Resolves to it. */
  openSolana?: () => Promise<string>;
  /** The one-time code's shape, set in the Turnkey dashboard (Gloam: 6 digits). */
  otp: { length: number; letters: boolean };
  /** Whether Turnkey holds a session: null while it is still loading, or in the sample flow. */
  signedIn: boolean | null;
  /**
   * Signs a message with the Gloam wallet (EIP-191), no prompt. Only for
   * rebuilding the private-balance backup key (src/money/recovery). Null in
   * the sample flow.
   */
  signMessage: ((message: string) => Promise<{ r: string; s: string }>) | null;
  /**
   * Signs a serialized unsigned EVM transaction with the Gloam wallet and sends
   * it through `rpcUrl`, returning its hash. Only the money layer calls it, and
   * only with MONEY_SEND_LIVE on (src/money/deposit.ts executeDeposit). Null in
   * the sample flow.
   */
  sendTransaction: ((p: { unsignedTransaction: `0x${string}`; rpcUrl: string }) => Promise<`0x${string}`>) | null;
  /**
   * Sends a call from the Gloam wallet through Turnkey's gas station, with
   * Gloam's Turnkey account paying the fee (src/money/gasStation.ts). Only the
   * money layer calls it, only for a vault deposit or its approve, and only
   * with MONEY_SEND_LIVE on. Null in the sample flow.
   */
  sendSponsored: ((p: { chainId: number; to: `0x${string}`; data?: `0x${string}`; value?: bigint; coin: string }) => Promise<`0x${string}`>) | null;
  /**
   * Deletes this account at Turnkey for good: the person's own sub-organization,
   * its login methods and the Gloam wallet's keys, signed with their own session,
   * then clears the session on the phone. Only Settings calls it, after
   * src/money/accountFunds found nothing left in the account. Null in the sample flow.
   */
  deleteAccount: (() => Promise<void>) | null;
};

export class WalletOpenError extends Error {
  constructor() { super('Wallet setup failed'); }
}

/** Only a specific rejection of the code means it was wrong. Never show raw SDK errors. */
export function authMessage(e: unknown): string {
  const parts: string[] = [];
  let x = e;
  for (let i = 0; x && i < 6; i++) {
    if (typeof x !== 'object') { parts.push(String(x)); break; }
    const error = x as { code?: unknown; message?: unknown; cause?: unknown };
    parts.push(String(error.code ?? ''), String(error.message ?? ''));
    x = error.cause;
  }
  const raw = parts.join(' | ');
  if (/cancel|dismiss/i.test(raw)) return 'Sign-in was closed before it finished.';
  if (/too many|rate.?limit|max_otp_initiated|\b429\b/i.test(raw)) return 'Too many attempts. Wait a few minutes before requesting another code.';
  if (/network|fetch failed|failed to fetch|timeout|timed out|offline/i.test(raw)) return "Couldn’t reach the sign-in service. Check your connection and try again.";
  if (/expired.*(otp|code)|(otp|code)[^|]*expired|no code was sent/i.test(raw)) return 'Request a new code and use the latest email.';
  if (/invalid_otp_code|invalid (otp|code)|(otp|code) (is )?(invalid|incorrect)|incorrect (otp|code)/i.test(raw)) return 'That code didn’t match. Use the latest email.';
  if (/getRandomValues|hpkeEncrypt|encryption target|key pair|key_pair/i.test(raw)) return 'Couldn’t secure sign-in on this device. Restart Gloam and try again.';
  if (/wallet setup/i.test(raw)) return 'Email verified. We couldn’t open your wallet. Try opening it again.';
  return 'Sign-in didn’t finish. Please try again.';
}
