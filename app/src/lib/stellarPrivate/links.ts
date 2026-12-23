/**
 * Gloam's links on Stellar, by their fragment. Light on purpose (no SDK, no
 * cryptography): the Vault reads it on every network to know a link is
 * Stellar's (components/app/VaultHub).
 *
 *   #xlm=<base58>             a claim link (./claimLink)
 *   #xlmreq=<base58|digits>   a payment request, or a private address (./requestLink)
 *
 * Neither key is another network's: Starknet's are "sn" and "snreq", Solana's
 * "sol" and "solreq", an EVM claim link is "claim" or a bare short code (no
 * "="), and an EVM request names its fields, none of them these. The fragment
 * is letters, digits and "=" only, which every chat app keeps inside a link,
 * and browsers never send it to a server.
 */
export const CLAIM_KEY = "xlm";
export const REQUEST_KEY = "xlmreq";

const body = (key: string, chars: string) => new RegExp(`^#${key}=(${chars})$`);
const CLAIM = body(CLAIM_KEY, "[1-9A-HJ-NP-Za-km-z]{16,200}");
// Digits are the QR's form. A link cut short still reads as one, so Pay can say it was cut.
const REQUEST = body(REQUEST_KEY, "[1-9A-HJ-NP-Za-km-z]{40,2400}|[0-9]{40,4200}");

export const claimBodyFromHash = (hash: string): string | null => CLAIM.exec(hash.trim())?.[1] ?? null;
export const requestBodyFromHash = (hash: string): string | null => REQUEST.exec(hash.trim())?.[1] ?? null;

/** Which Stellar link a fragment carries, or null for anything else. */
export function stellarLinkKind(hash: string): "claim" | "request" | null {
  if (claimBodyFromHash(hash)) return "claim";
  if (requestBodyFromHash(hash)) return "request";
  return null;
}
