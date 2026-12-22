/**
 * Where a cash out may not go. Shared by the app (before proving) and the
 * relay (before anything is checked or sent).
 *
 * A cash out to the vault itself lowers the vault's books while the money
 * stays put: the coin becomes a surplus only the owner can sweep, and a token
 * is stuck for good (audit I-3). The memo board has no way to pay anything
 * out either. The same goes for a token contract (the asset's own, or any other
 * token listed on the network) and a swap router, which sends what it holds to
 * the treasury, and GloamProofStage, which passes on any call for anyone. The zero address the vault refuses itself, but only after a
 * split cash out has already spent its first step. Only the note owner picks
 * the address, so this guards against a slip, not an attack.
 *
 * Token contracts and routers are matched on their own chain only: an address
 * is nobody's wallet on a chain where it is just an address.
 *
 * The rule and its messages are the SDK's, so an agent sending from its own
 * wallet gets the same answer. The app adds its own token and router lists on
 * top, so one added here is refused from that moment, whatever the SDK knows.
 */
import { CASH_OUT_TO_VAULT_MESSAGE, cashOutTargetProblem as sdkCashOutTargetProblem } from "@gloamtrade/sdk";
import { NETWORK_KEYS, getNetwork } from "./networks";
import { shieldTokensFor } from "./tokens";
import { swapRoutersOn } from "./vaultSwap";

export {
  CASH_OUT_TO_BOARD_MESSAGE,
  CASH_OUT_TO_ROUTER_MESSAGE,
  CASH_OUT_TO_STAGE_MESSAGE,
  CASH_OUT_TO_TOKEN_MESSAGE,
  CASH_OUT_TO_VAULT_MESSAGE,
  CASH_OUT_TO_ZERO_MESSAGE,
} from "@gloamtrade/sdk";

type VaultAddresses = {
  chainId: number;
  pool: string | null;
  payMemo?: { address: string } | null;
};

/** Why a cash out to `to` on this network would be lost, or null when it is fine. */
export function cashOutTargetProblem(to: string, net: VaultAddresses): string | null {
  const routers = swapRoutersOn(net.chainId);
  return sdkCashOutTargetProblem(to, {
    chainId: net.chainId,
    pool: net.pool,
    payMemo: net.payMemo?.address,
    routers: routers.map((r) => r.address),
    // The tokens Gloam lists here, and what a swap can end in (WETH, the stock tokens), listed or not.
    tokens: [...shieldTokensFor(net.chainId).map((t) => t.address), ...routers.flatMap((r) => [...r.assets, ...(r.weth ? [r.weth] : [])])],
  });
}

/**
 * Why a cash out to `to` would be lost at `receiver`, the wallet it forwards to, or null
 * when that is fine. On Tempo a TIP-1022 virtual address forwards whatever it is sent to
 * its master, which can be the vault, a router or GloamProofStage as much as a wallet, so
 * the same rule is read for the master too (the literal address is checked on its own by
 * cashOutTargetProblem). The master is read from the chain (lib/tip403Server).
 */
export function forwardedCashOutProblem(to: string, receiver: string, net: VaultAddresses): string | null {
  if (receiver.trim().toLowerCase() === to.trim().toLowerCase()) return null;
  const problem = cashOutTargetProblem(receiver, net);
  return problem ? `That Tempo address forwards everything to ${receiver}. ${problem.replace(/^That address is /, "That one is ")}` : null;
}

/**
 * Why a cash out that lands on another chain would be lost at `to` there, or
 * null when it is fine. The same rule as cashOutTargetProblem, read for the
 * chain the money lands on: a cash out through Relay, or through Circle from
 * Starknet, pays `to` on `chainId`, where Gloam's vaults (the new one and the
 * old), its memo board, its move and swap routers, GloamProofStage and the
 * tokens take nothing back out. Those paths once checked only the zero address
 * and the token (GodwinXbt, 17 December 2026). On a chain Gloam has no vault
 * on, only the zero address and GloamProofStage are refused. 0x addresses only:
 * a Solana recipient is read from Solana itself (lib/solanaRecipient).
 */
export function cashOutTargetProblemOn(chainId: number, to: string, chain: string): string | null {
  const net = NETWORK_KEYS.map(getNetwork).find((n) => n.chainId === chainId) ?? null;
  const problem = cashOutTargetProblem(to, { chainId, pool: net?.pool ?? null, payMemo: net?.payMemo ?? null });
  const target = to.trim().toLowerCase();
  const old = [net?.legacyVault?.pool, net?.moveRouter, net?.moveRouter2].some((a) => a?.toLowerCase() === target);
  // "The vault itself" reads as the one the money leaves; on another chain, say which.
  if (problem === CASH_OUT_TO_VAULT_MESSAGE) return `That address is Gloam's vault on ${chain}, not a wallet. Cash out to a wallet you control.`;
  if (!problem && old) return `That address is one of Gloam's contracts on ${chain}, not a wallet. Cash out to a wallet you control.`;
  return problem;
}
