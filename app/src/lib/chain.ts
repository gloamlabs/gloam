import { defineChain, type Chain } from "viem";
import { displayAmount } from "./amountShort";

/** Robinhood Chain mainnet */
export const robinhood = defineChain({
  id: 4663,
  name: "Robinhood Chain",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: {
    default: {
      http: ["https://rpc.mainnet.chain.robinhood.com"],
    },
  },
  // RobinScan, Etherscan's explorer for Robinhood Chain, which people use and
  // ask for. (The explorer.mainnet host the testnet pattern suggests fails its
  // TLS handshake, so links built on it went nowhere; checked 2026-10-22.)
  blockExplorers: {
    default: {
      name: "RobinScan",
      url: "https://robin.etherscan.io",
    },
  },
  // Multicall3 at its usual address, so batched reads go out as one call
  contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } },
});

/** Robinhood Chain testnet, product default */
export const robinhoodTestnet = defineChain({
  id: 46630,
  name: "Robinhood Chain Testnet",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: {
    default: {
      http: ["https://rpc.testnet.chain.robinhood.com"],
    },
  },
  blockExplorers: {
    default: {
      name: "Robinhood Testnet Explorer",
      url: "https://explorer.testnet.chain.robinhood.com",
    },
  },
  // Multicall3 at its usual address, so batched reads go out as one call
  contracts: { multicall3: { address: "0xcA11bde05977b3631167028862bE2a173976CA11" } },
  testnet: true,
});

export const PRODUCT_CHAIN = robinhoodTestnet;
export const PRODUCT_CHAIN_ID = robinhoodTestnet.id;

export function shortAddress(addr: string, chars = 4) {
  if (!addr || addr.length < 10) return addr;
  return `${addr.slice(0, 2 + chars)}…${addr.slice(-chars)}`;
}

/** A native coin balance in wei on screen: two places, cut down (lib/amountShort displayAmount). */
export function formatEth(wei: bigint) {
  return displayAmount(wei, 18);
}

/** EIP-3085 params for any viem chain, so a wallet can add + switch to it. */
export function walletParamsForChain(chain: Chain) {
  return {
    chainId: `0x${chain.id.toString(16)}`,
    chainName: chain.name,
    nativeCurrency: chain.nativeCurrency,
    rpcUrls: [...chain.rpcUrls.default.http],
    blockExplorerUrls: chain.blockExplorers
      ? [chain.blockExplorers.default.url]
      : [],
  } as const;
}

