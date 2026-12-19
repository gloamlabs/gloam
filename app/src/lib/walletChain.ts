"use client";

/**
 * Switching the connected browser wallet to a network, adding it first when
 * the wallet doesn't know it. Kept out of lib/chain, which servers, scripts and
 * the GAME plugin import, so that file never pulls in the browser wallet store.
 */
import type { Chain } from "viem";
import { browserProvider } from "./browserWallets";
import { robinhoodTestnet, walletParamsForChain } from "./chain";

/**
 * Ask the injected wallet to add + switch to the given chain. Network-agnostic:
 * pass the active network's chain so the "wrong network" fix lands the user on
 * whichever chain they selected (Robinhood or Tempo), not always Robinhood.
 */
export async function ensureWalletOnChain(chain: Chain): Promise<boolean> {
  // the browser wallet the person connected (lib/browserWallets), not
  // whichever extension holds window.ethereum when several are installed
  const eth = browserProvider();
  if (!eth?.request) return false;
  const params = walletParamsForChain(chain);
  try {
    await eth.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: params.chainId }],
    });
    return true;
  } catch (e) {
    const code = (e as { code?: number })?.code;
    // 4902 = chain not added
    if (code === 4902 || code === -32603) {
      try {
        await eth.request({
          method: "wallet_addEthereumChain",
          params: [params],
        });
        return true;
      } catch {
        return false;
      }
    }
    return false;
  }
}

/**
 * Ask the injected wallet to add + switch to Robinhood testnet.
 * Use when the user is connected on the wrong network for writes.
 */
export async function ensureRhTestnetWallet(): Promise<boolean> {
  return ensureWalletOnChain(robinhoodTestnet);
}
