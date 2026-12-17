/**
 * Arbitrum One mainnet: the one place its values live, for the SDK, the MCP
 * server and the app (which can also take them from NEXT_PUBLIC_ARBITRUM_* at
 * build time, app/src/lib/arbitrum.ts).
 *
 * Arbitrum One is an Ethereum rollup on Nitro, chain id 42161 (0xa4b1), blocks
 * about every 0.28 s, gas paid in ETH. ArbOS 61 (read 17 December 2026): a
 * transaction may use at most 32,000,000 gas of execution, the base fee sits at
 * its 0.02 gwei floor, and the sequencer takes a transaction of at most 95,000
 * bytes (Nitro's default). Each transaction also pays for its bytes posted to
 * Ethereum, counted in the same gas (NodeInterface gasEstimateL1Component): on
 * 17 December 2026 about 199,000 gas for a 61 KB post-quantum deposit and
 * 497,000 for a 153 KB cash out, cents either way.
 *
 * The vault lists ETH (native, so nativeShield is on), Circle's USDC
 * 0xaf88d065e77c8cC2239327C5EDb3A432268e5831 and USDT0
 * 0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9, both 6 decimals (checked on chain
 * 17 December 2026). Its owner is the stock VaultOwnerGuard: ETH is a real native
 * coin here, so the vault's sweepStrayNative only reaches ETH that backs no note.
 *
 * Arbitrum One is born post-quantum (src/pq.ts isPqOnlyChain): its one vault
 * checks hash-based proofs (pq-core's verifiers, the same as every other EVM
 * mainnet's vault), with no older Groth16 vault and no move router.
 * PQ_VAULTS[42161] is this file's pool. A cash out or private send (about 153 KB)
 * is over 95,000 bytes, so it goes through GloamProofStage in parts
 * (src/proofStage.ts: three parts a write, as on Robinhood Chain, another
 * Arbitrum chain). A deposit (about 61 KB) fits one transaction. Shareable
 * proofs (funds, payment, payroll total) stay Groth16 on the ceremony's final
 * keys, as on every chain.
 *
 * Until the pool and its deploy block are in, Arbitrum One does not exist for the
 * SDK: arbitrumMainnetConfig() returns null, gloamNetworks() leaves it out, and
 * the builders refuse chain 42161 instead of guessing a pool.
 *
 * Logs: https://arb1.arbitrum.io/rpc keeps every log and takes eth_getLogs over
 * at most 10,000,000 blocks for one address (with or without topics; 30,000
 * with no address), and refuses an answer of more than 10,000 logs, which the
 * sync splits (measured 17 December 2026). publicnode's Arbitrum endpoint
 * refuses every eth_getLogs without a token, so it is not listed. A keyed RPC
 * goes in the app's env (GLOAM_RPC_URL_42161 on the server,
 * NEXT_PUBLIC_ARBITRUM_RPC_URL in the browser), never in this file.
 *
 * FILLED IN AFTER THE DEPLOY (DEPLOY-ARBITRUM.md): pool, deployBlock, payMemo
 * and payMemoBlock, by contracts/arbitrum-mainnet-after-deploy.sh, which reads
 * them from the deploy. Write the blocks as bigints (123n). Keep each field on
 * its own line: the after-deploy script finds them by their text.
 */
import type { Address } from "viem";
import { redactRpcUrl } from "./elysium.js";

/** One token the Arbitrum One vault lists, with the decimals read on chain. */
export interface ArbitrumToken {
  address: Address;
  decimals: number;
}

export interface ArbitrumMainnetInput {
  /** Arbitrum One's chain id: 42161. */
  chainId: number;
  /** Public RPCs, in order; the first answers eth_getLogs. No API key. */
  rpcUrls: readonly string[];
  /** The block explorer's base URL, without a trailing slash. */
  explorerUrl: string;
  /** Circle's native USDC, 6 decimals. */
  usdc: ArbitrumToken;
  /** USDT0, 6 decimals. */
  usdt0: ArbitrumToken;
  /** ShieldPoolPayments on Arbitrum One, its post-quantum vault, from the deploy. */
  pool: Address | null;
  /** Block the pool's deploy transaction landed in. */
  deployBlock: bigint | null;
  /** The payment-message board (GloamPayMemo), if deployed. */
  payMemo: Address | null;
  /** Block the board's deploy transaction landed in. */
  payMemoBlock: bigint | null;
}

export const ARBITRUM_MAINNET: ArbitrumMainnetInput = {
  chainId: 42161,
  rpcUrls: ["https://arb1.arbitrum.io/rpc"],
  explorerUrl: "https://arbiscan.io",
  usdc: { address: "0xaf88d065e77c8cC2239327C5EDb3A432268e5831", decimals: 6 },
  usdt0: { address: "0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9", decimals: 6 },
  pool: null,
  deployBlock: null,
  payMemo: null,
  payMemoBlock: null,
};

/** Arbitrum One's chain id (0xa4b1). */
export const ARBITRUM_MAINNET_CHAIN_ID = 42161;

/** Arbitrum Sepolia. Gloam has no vault there; never taken for mainnet. */
export const ARBITRUM_SEPOLIA_CHAIN_ID = 421614;

/** ETH, Arbitrum One's gas coin, which the vault lists natively. */
export const ARBITRUM_NATIVE_CURRENCY = { name: "Ether", symbol: "ETH", decimals: 18 } as const;

/** Blocks per eth_getLogs https://arb1.arbitrum.io/rpc takes for one address (10,000,001 is refused). */
export const ARBITRUM_LOG_RANGE_DEFAULT = 10_000_000;

/** Chain ids Gloam already runs on, mainnet and testnet: none of them can be Arbitrum One. */
const OTHER_GLOAM_CHAIN_IDS = new Set([1, 56, 4663, 4217, 8453, 99901, 5042, 46630, 42431, 84532, 11155111, 99801]);

/** Arbitrum One with every value in and checked. */
export interface ArbitrumMainnet {
  chainId: number;
  rpcUrls: readonly string[];
  explorerUrl: string;
  usdc: ArbitrumToken;
  usdt0: ArbitrumToken;
  pool: Address;
  deployBlock: bigint;
  payMemo: { address: Address; deployBlock: bigint } | null;
}

const isAddress = (v: unknown): v is Address => typeof v === "string" && /^0x[0-9a-fA-F]{40}$/.test(v) && !/^0x0{40}$/.test(v);
const isHttpsUrl = (v: unknown): v is string => typeof v === "string" && /^https:\/\/[^\s/]+[^\s]*$/.test(v);

const USDC = "0xaf88d065e77c8cc2239327c5edb3a432268e5831";
const USDT0 = "0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9";

/**
 * Checks a set of Arbitrum One values. Returns null while the pool or its block
 * is missing; throws on a value that is in but wrong (another chain's id,
 * Arbitrum Sepolia's, an RPC that is not https, a stablecoin that is not the one
 * read on chain or not 6 decimals), so a typo fails loudly instead of pointing
 * money at the wrong chain or contract.
 */
export function checkArbitrumMainnet(input: ArbitrumMainnetInput, name = "ARBITRUM_MAINNET"): ArbitrumMainnet | null {
  const { chainId, rpcUrls, explorerUrl, pool, deployBlock, payMemo, payMemoBlock } = input;
  if (!Number.isSafeInteger(chainId) || chainId <= 0) throw new Error(`${name}.chainId is not a chain id: ${chainId}`);
  if (chainId === ARBITRUM_SEPOLIA_CHAIN_ID) throw new Error(`${name}.chainId is ${chainId}, Arbitrum Sepolia, not Arbitrum One`);
  if (OTHER_GLOAM_CHAIN_IDS.has(chainId)) throw new Error(`${name}.chainId is ${chainId}, another chain Gloam runs on`);
  if (chainId !== ARBITRUM_MAINNET_CHAIN_ID) throw new Error(`${name}.chainId must be ${ARBITRUM_MAINNET_CHAIN_ID}, Arbitrum One's, got ${chainId}`);
  if (!Array.isArray(rpcUrls) || rpcUrls.length === 0) throw new Error(`${name}.rpcUrls must list at least one RPC`);
  for (const u of rpcUrls) if (!isHttpsUrl(u)) throw new Error(`${name}.rpcUrls must be https URLs, got ${u}`);
  if (!isHttpsUrl(explorerUrl)) throw new Error(`${name}.explorerUrl must be an https URL, got ${explorerUrl}`);
  const { usdc, usdt0 } = input;
  if (!usdc || usdc.address?.toLowerCase() !== USDC) throw new Error(`${name}.usdc.address must be Circle's USDC on Arbitrum One, 0xaf88d065e77c8cC2239327C5EDb3A432268e5831, got ${usdc?.address}`);
  if (usdc.decimals !== 6) throw new Error(`${name}.usdc.decimals must be 6, got ${usdc.decimals}`);
  if (!usdt0 || usdt0.address?.toLowerCase() !== USDT0) throw new Error(`${name}.usdt0.address must be USDT0 on Arbitrum One, 0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9, got ${usdt0?.address}`);
  if (usdt0.decimals !== 6) throw new Error(`${name}.usdt0.decimals must be 6, got ${usdt0.decimals}`);
  if (pool === null || deployBlock === null) return null;
  if (!isAddress(pool)) throw new Error(`${name}.pool is not a pool address: ${pool}`);
  if (deployBlock <= 0n) throw new Error(`${name}.deployBlock must be the deploy block, got ${deployBlock}`);
  let memo: ArbitrumMainnet["payMemo"] = null;
  if (payMemo !== null || payMemoBlock !== null) {
    if (!isAddress(payMemo)) throw new Error(`${name}.payMemo is not an address: ${payMemo}`);
    if (payMemoBlock === null || payMemoBlock <= 0n) throw new Error(`${name}.payMemoBlock must be the board's deploy block, got ${payMemoBlock}`);
    memo = { address: payMemo, deployBlock: payMemoBlock };
  }
  return {
    chainId,
    rpcUrls: [...rpcUrls],
    explorerUrl: explorerUrl.replace(/\/+$/, ""),
    usdc: { address: usdc.address, decimals: 6 },
    usdt0: { address: usdt0.address, decimals: 6 },
    pool,
    deployBlock,
    payMemo: memo,
  };
}

/** This file is public and ships in the npm package: an RPC URL with an API key in it is refused. */
function noKeyInFile(input: ArbitrumMainnetInput, name: string) {
  for (const u of input.rpcUrls) {
    if (redactRpcUrl(u) !== u) {
      throw new Error(`${name}.rpcUrls has an API key in it; put a keyed RPC in the app's NEXT_PUBLIC_ARBITRUM_RPC_URL or GLOAM_RPC_URL_42161, never in this file`);
    }
  }
}

/** Arbitrum One as filled in above, or null until its pool and deploy block are in. */
export function arbitrumMainnetConfig(): ArbitrumMainnet | null {
  noKeyInFile(ARBITRUM_MAINNET, "ARBITRUM_MAINNET");
  return checkArbitrumMainnet(ARBITRUM_MAINNET);
}
