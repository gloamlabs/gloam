/**
 * Whether a Solana address typed as where a cash out lands is a wallet, read
 * from Solana itself. A token account or a mint (owned by a token program) or
 * a program can't be a cash out's destination: the money would land in a
 * token account that no one can sign for. A wallet, a fresh address and a
 * program's address held for someone (a Squads vault, say) pass.
 *
 * The same read a cash out from Starknet to Solana makes
 * (starknetPrivacy/cctpOutSolanaServer): getMultipleAccounts, the account's
 * owner and whether it is a program. A node that doesn't answer is
 * "unavailable", and the cash out waits for one that does (fail closed), as
 * that path does.
 */

/** The SPL Token and Token-2022 programs (public program ids, not secrets). */
export const SOLANA_TOKEN_PROGRAMS: readonly string[] = [
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", // ggignore
  "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb", // ggignore
];

/** An account as getMultipleAccounts shows it (null: nothing there yet). */
export type SolanaAccountSeen = { owner?: unknown; executable?: unknown } | null | undefined;

/** Owned by a token program (a token account or a mint), or a program itself: not a wallet. */
export function solanaNotAWallet(a: SolanaAccountSeen): boolean {
  return Boolean(a && (a.executable === true || (typeof a.owner === "string" && SOLANA_TOKEN_PROGRAMS.includes(a.owner))));
}

export type SolanaWalletCheck = "wallet" | "not_a_wallet" | "unavailable";

/** What each answer but "wallet" says. */
export const SOLANA_WALLET_CHECK_MESSAGE: Record<Exclude<SolanaWalletCheck, "wallet">, string> = {
  not_a_wallet: "That's a token account or a program, not a wallet. Enter the wallet's own address.",
  unavailable: "Solana is slow to answer. Try again.",
};

/** A JSON-RPC call to a Solana node: the method's result, or a throw. */
export type SolanaRpcRead = <T>(method: string, params: unknown[]) => Promise<T>;

/** Read `addresses` from Solana in one call: what is at each, or null when the node didn't answer in full. */
export async function readSolanaAccounts(addresses: string[], rpc: SolanaRpcRead): Promise<SolanaAccountSeen[] | null> {
  try {
    const r = await rpc<{ value?: unknown }>("getMultipleAccounts", [addresses, { encoding: "base64", commitment: "confirmed" }]);
    const value = r?.value;
    return Array.isArray(value) && value.length === addresses.length ? (value as SolanaAccountSeen[]) : null;
  } catch {
    return null;
  }
}

/** Whether `address` is a wallet a cash out can land in. */
export async function checkSolanaWallet(address: string, rpc: SolanaRpcRead): Promise<SolanaWalletCheck> {
  const got = await readSolanaAccounts([address], rpc);
  if (!got) return "unavailable";
  return solanaNotAWallet(got[0]) ? "not_a_wallet" : "wallet";
}
