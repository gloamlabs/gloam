/**
 * Arbitrum One in the app: the Ethereum rollup on Nitro, mainnet, chain id
 * 42161, blocks about every 0.28 s, gas paid in ETH. The vault lists ETH
 * (native), Circle's USDC and USDT0, both 6 decimals.
 *
 * Arbitrum One is born post-quantum: its one vault checks hash-based proofs,
 * like every other EVM mainnet's new vault, with no older Groth16 vault and no
 * move router (lib/pqVaults withPqVault gives it proofSystem "pq" whatever
 * NEXT_PUBLIC_PQ_VAULTS says). A cash out or private send is too large for one
 * transaction (Nitro's sequencer takes 95,000 bytes), so it goes through
 * GloamProofStage in parts, three a write. Runbook: DEPLOY-ARBITRUM.md.
 *
 * Arbitrum is also a bridge origin and a cross-chain cash-out destination
 * (lib/bridge, lib/cashOutCrossChain) whether or not this is on: those move
 * money from or to a wallet on Arbitrum, not into a Gloam vault there.
 *
 * OFF by default, like Arc before its launch: it shows only when
 * NEXT_PUBLIC_ARBITRUM_ENABLED is "1" (or "true", "on", "yes") AND its pool is
 * in (packages/sdk/src/arbitrum.ts, written by
 * contracts/arbitrum-mainnet-after-deploy.sh, or NEXT_PUBLIC_ARBITRUM_POOL and
 * NEXT_PUBLIC_ARBITRUM_DEPLOY_BLOCK). A preview build or a missing variable
 * leaves it hidden. Off, or with the pool missing, Arbitrum One does not exist
 * as a Gloam network anywhere: the app, the API, the relay, Bring money over
 * into the vault, cross-chain cash outs from it, the remote MCP, Glim and proofs
 * act as if it were not there. On, a value that is in but wrong fails the build
 * instead of quietly pointing money somewhere else.
 *
 *   NEXT_PUBLIC_ARBITRUM_ENABLED          "1" turns it on; unset or anything else: off
 *   NEXT_PUBLIC_ARBITRUM_POOL             the vault, from the deploy (overrides the SDK file)
 *   NEXT_PUBLIC_ARBITRUM_DEPLOY_BLOCK     its deploy block
 *   NEXT_PUBLIC_ARBITRUM_PAY_MEMO         the memo board, optional
 *   NEXT_PUBLIC_ARBITRUM_PAY_MEMO_BLOCK   its deploy block
 *   NEXT_PUBLIC_ARBITRUM_LOG_RANGE        largest eth_getLogs range the RPC takes, default 1,000,000
 *   NEXT_PUBLIC_ARBITRUM_LIVE_SINCE       the day it went live, as the copy writes dates; required with the flag
 *
 * Server only (never NEXT_PUBLIC_):
 *   GLOAM_RPC_URL_42161                   recommended: a keyed Arbitrum One RPC for the relay, the leaf
 *                                         list, stats and proofs (lib/serverRpc). The public RPC keeps
 *                                         every log, so the server runs without it, on the public RPC.
 *   GLOAM_RELAY_HOURLY_SPEND_42161        ETH the relay may spend on gas an hour, default 0.02
 *   GLOAM_RELAY_MAX_GAS_GWEI_42161        the relay's gas price ceiling, default 0.2 gwei ("off" for none)
 *
 * NEXT_PUBLIC_ variables are written into the build, so each is named in full
 * below (Next only inlines process.env.NEXT_PUBLIC_X written out like that).
 */
import {
  ARBITRUM_MAINNET,
  ARBITRUM_MAINNET_CHAIN_ID,
  checkArbitrumMainnet,
  type ArbitrumMainnet,
  type ArbitrumMainnetInput,
} from "@gloamtrade/sdk";

/**
 * NEXT_PUBLIC_ARBITRUM_ENABLED read as the switch: on only for "1", "true",
 * "on" or "yes" (any case). Unset, empty or anything else is off.
 * csp.config.mjs reads the variable by the same rule.
 */
export function arbitrumFlagFrom(raw: string | undefined): boolean {
  return /^(1|true|on|yes)$/i.test((raw ?? "").trim());
}

/** The flag on its own, values or not. */
export const ARBITRUM_FLAG = arbitrumFlagFrom(process.env.NEXT_PUBLIC_ARBITRUM_ENABLED);

const text = (v: string | undefined) => (v && v.trim() ? v.trim() : null);

function blockFrom(v: string | undefined, fallback: bigint | null): bigint | null {
  const t = text(v);
  if (t === null) return fallback;
  try {
    return BigInt(t);
  } catch {
    // Not a number: checkArbitrumMainnet refuses -1 as a deploy block.
    return BigInt(-1);
  }
}

/** The SDK's values with any NEXT_PUBLIC_ARBITRUM_* set on top. */
export function arbitrumInput(): ArbitrumMainnetInput {
  const sdk = ARBITRUM_MAINNET;
  return {
    ...sdk,
    pool: (text(process.env.NEXT_PUBLIC_ARBITRUM_POOL) as `0x${string}` | null) ?? sdk.pool,
    deployBlock: blockFrom(process.env.NEXT_PUBLIC_ARBITRUM_DEPLOY_BLOCK, sdk.deployBlock),
    payMemo: (text(process.env.NEXT_PUBLIC_ARBITRUM_PAY_MEMO) as `0x${string}` | null) ?? sdk.payMemo,
    payMemoBlock: blockFrom(process.env.NEXT_PUBLIC_ARBITRUM_PAY_MEMO_BLOCK, sdk.payMemoBlock),
  };
}

/**
 * Arbitrum One as the app runs it: null while the flag is off or the pool is
 * not in. Throws on a wrong value only while the flag is on.
 */
export const ARBITRUM: ArbitrumMainnet | null = ARBITRUM_FLAG
  ? checkArbitrumMainnet(arbitrumInput(), "Arbitrum One (NEXT_PUBLIC_ARBITRUM_* or packages/sdk/src/arbitrum.ts)")
  : null;

/** Arbitrum One is on in this build: the flag and the pool. */
export const ARBITRUM_ENABLED = ARBITRUM !== null;

/** Arbitrum One's chain id, 42161. Its vault checks post-quantum proofs; a shareable proof for it (funds, payment) uses the final keys. */
export const ARBITRUM_CHAIN_ID = ARBITRUM_MAINNET_CHAIN_ID;

/** True for chain 42161 while Arbitrum One is on. */
export function isArbitrumChainId(chainId: unknown): boolean {
  return ARBITRUM !== null && Number(chainId) === ARBITRUM.chainId;
}

/**
 * Largest eth_getLogs range the app asks Arbitrum One's RPC for. arb1.arbitrum.io
 * takes up to 10,000,000 blocks for one address but refuses an answer of more
 * than 10,000 logs; at about 3.6 blocks a second 1,000,000 blocks is under
 * three days, which keeps each answer small and the reads in parallel short.
 */
export const ARBITRUM_LOG_RANGE_APP_DEFAULT = 1_000_000;
export const ARBITRUM_LOG_RANGE: bigint = (() => {
  const t = text(process.env.NEXT_PUBLIC_ARBITRUM_LOG_RANGE);
  const n = t === null ? ARBITRUM_LOG_RANGE_APP_DEFAULT : Number(t);
  return Number.isSafeInteger(n) && n >= 100 && n <= 10_000_000 ? BigInt(n) : BigInt(ARBITRUM_LOG_RANGE_APP_DEFAULT);
})();

/**
 * The day Arbitrum One went live, written the way the copy writes dates
 * ("9 December 2026"). Set with the flag on launch day; with Arbitrum One on
 * and no date the build fails, so no page ever says "live since" with nothing
 * after it.
 */
export const ARBITRUM_LIVE_SINCE: string = (() => {
  const t = text(process.env.NEXT_PUBLIC_ARBITRUM_LIVE_SINCE);
  if (t) return t;
  if (ARBITRUM) throw new Error("Arbitrum One is on: set NEXT_PUBLIC_ARBITRUM_LIVE_SINCE to the day it went live, for example \"9 December 2026\"");
  return "";
})();
