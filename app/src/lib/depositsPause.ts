/**
 * Every new deposit on a mainnet is paused, 1 Jan 2027: the Relay bridge, which
 * Gloam uses to bring money in, was exploited and has paused. It covers every EVM
 * vault, Solana and Starknet, and every way of bringing money in from another
 * network. Nothing on chain changed. Money already private, and a transfer that
 * is already on its way, work as before: private payments, claim links, swaps,
 * payroll, cash out, the move to the new vault, and finishing a bring-in.
 * Testnets stay open.
 *
 * Reopen: set `all` to false (or revert the commit that added it) and deploy.
 */
export const DEPOSIT_PAUSE = { all: true };

/**
 * The older pause, still underneath: deposits into the EVM vaults are paused from the app, the bring-in API and the
 * gas station while the vaults' proofs move off BN254 (Ethereum Foundation
 * warning, 6 Dec 2026). Nothing on chain changed: the limits are as they were,
 * and private payments, swaps and cash out keep working for money already
 * inside. Solana and Starknet don't use these vaults and stay open. Testnets
 * stay open for testing.
 *
 * Reopen that one: set NEXT_PUBLIC_DEPOSITS_OPEN=1 on Vercel and redeploy (it is read at
 * build time in the browser), or delete this pause.
 *
 * A network whose vault is the new, post-quantum one (lib/pqVaults: the switch
 * NEXT_PUBLIC_PQ_VAULTS on and its new vault filled in) takes deposits again:
 * they go into the new vault. The pause stays on every network that has not moved.
 */

export const DEPOSITS_PAUSED_TITLE = "Deposits are paused for now";
export const DEPOSITS_PAUSED_MESSAGE =
  "Deposits are paused for now. Your private balance, payments and cash out work as usual.";

/** Whether a new deposit into this EVM network's vault is refused right now. */
export function depositsPaused(net: { testnet: boolean; proofSystem?: "groth16" | "pq" }): boolean {
  if (allDepositsPaused(net.testnet)) return true;
  if (net.proofSystem === "pq") return false;
  return !net.testnet && process.env.NEXT_PUBLIC_DEPOSITS_OPEN !== "1";
}

/** Whether every new deposit is refused right now: what Solana, Starknet and the routes that bring money in ask. */
export function allDepositsPaused(testnet: boolean): boolean {
  return DEPOSIT_PAUSE.all && !testnet;
}
