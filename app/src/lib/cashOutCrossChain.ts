/**
 * Cash out to another chain, in one step, through Relay (relay.link).
 *
 * A cash out normally lands as the same token on the vault's own chain. Here
 * the vault pays a one-time Relay deposit address instead, and Relay delivers
 * a stablecoin on the chain the person picked (USDG on Robinhood Chain out as
 * USDC on Base, say). Nothing new touches the vault: it is an ordinary
 * unshield whose recipient is that deposit address.
 *
 * The deposit address is a "strict" one: Relay binds it to one order with the
 * exact amount, the recipient on the other chain and a refund address on this
 * chain. Paid exactly, the order fills at the quoted price or better than its
 * minimum. Paid short, or if the fill would land under the minimum, Relay
 * refunds the money to the refund address on this chain (the person's own
 * wallet). Strict orders are never requoted, so the order's request id tracks
 * it to the end (app/api/bridge/status).
 *
 * The unshield proof binds the recipient and the amount, so both are fixed
 * before the proof is made: the address from the quote, and the amount the
 * vault pays it, which is the note's amount less the vault's cash-out fee
 * (ShieldPoolCore.unshield pays `amount - fee` to `to`). The quote is asked
 * for exactly that net amount, and readCrossChainQuote refuses one whose
 * deposit, amount, token, recipient or refund address differ from what was
 * asked. crossChainProblem checks the same again in the browser, right before
 * the proof and once more against the proof's own call.
 *
 * Only chains where Relay offers strict deposit addresses are sources. Live
 * strict quotes on 2026-11-09 worked from Robinhood Chain (USDG), Base (USDC,
 * USDT) and Ethereum (USDC, USDT, USDG, PYUSD) into USDC on Base, Ethereum,
 * Arbitrum and Solana. On 2026-11-19 they worked into USDT and USDC on BNB
 * Chain from Robinhood Chain USDG, Base USDC and USDT, and Ethereum USDC, USDT,
 * USDG and PYUSD: 9.95 in came out at 9.85 to 9.91 from Robinhood Chain or
 * Base, and 9.68 to 9.76 from Ethereum. On 2026-11-22 they worked from BNB
 * Chain USDT and USDC (18 decimals there) into USDC on Base, Arbitrum and
 * Solana and USDG on X Layer. On 2026-12-02 they worked from Elysium USDC: 20
 * in came out at 19.94 USDC on Base, Arbitrum or Solana. The same day they
 * worked from Arc USDC (its 6-decimal ERC-20): 20 in came out at 19.963 USDC on
 * Base, 19.929 on Ethereum, 19.961 on Arbitrum and 19.959 on Solana; and into
 * Arc USDC from Base USDC (19.973), Ethereum USDC (19.844) and Robinhood Chain
 * USDG (19.962). Arc is a source and a destination only while it is on (lib/arc).
 * Arbitrum One's vault is a source only while it is on (lib/arbitrum), with its USDC
 * and USDT0; arbitrum-usdc stays a destination either way (Relay delivers to a wallet
 * there), never from Arbitrum's own vault. Relay already gave deposit addresses from
 * Arbitrum USDC and USDT for Bring money over; the strict quotes out of the vault are
 * checked live before the flag goes on (selftest-arbitrum-everywhere, XCHAIN_LIVE=1). Tempo answered "strict
 * is not supported for this origin chain", so a cash out on Tempo stays on Tempo
 * for now. Elysium HYPE (and its other coins) got "Deposit addresses only
 * supported for major tokens", so only its USDC leaves this way.
 *
 * Solana is a source too, but not a vault: the money leaves a private account
 * there (lib/solanaRings) with a withdrawal to the deposit address, and a refund
 * goes to that account's own public address. Its order is read by the same
 * checks, with base58 addresses compared exactly. Relay's docs don't say whether
 * Solana takes strict deposit addresses, so the route asks for one first and
 * takes an open one only when Relay says strict isn't offered from there
 * (strictNotOffered). An open address is still made for this one order; money
 * sent to it later, or a different amount, would be filled as a new order at
 * that moment's price instead of refunded.
 *
 * NEAR Intents (lib/nearIntents), behind its flag, is a second route here: BTC,
 * ZEC, SOL, NEAR and more, from the chains 1Click reaches. Its destinations
 * carry `via: "near"` and an id starting with "near:". They are quoted by
 * /api/near-intents/cash-out, never by Relay's route, and crossChainProblem
 * holds them to the same rule: the proof pays exactly the deposit address and
 * amount that were priced, for the recipient and refund wallet shown.
 *
 * Cross-chain is for "now" only. A cash out for later, or in pieces, stays on
 * its own chain: a scheduled proof can wait hours, and an order's price
 * should not.
 */
import { decodeFunctionData, formatUnits, isAddress, parseAbi, parseUnits, zeroAddress } from "viem";
import { displayAmountNumber } from "./amountShort";
import { BRIDGE_MAX_USD, BRIDGE_MIN_USD, RELAY_REFERRER, relayChainName } from "./bridge";
import { relayDepositAddress, relayError, relayFees, relayRequestId, relayStepTx } from "./relayQuote";
import { ARC } from "./arc";
import { ARBITRUM } from "./arbitrum";
import { cashOutTargetProblemOn } from "./cashOutTarget";
import {
  NEAR_CASH_OUT_MARGIN_MS,
  NEAR_COINS,
  NEAR_OUT_ENABLED,
  nearAddressProblem,
  nearVaultAsset,
  type NearCoin,
  type NearKind,
  type NearQuote,
  type NearVaultAsset,
} from "./nearIntents";

/** Relay's id for Solana. */
export const SOLANA_RELAY_ID = 792703809;

/** Slippage asked of Relay on a stablecoin to stablecoin route, in basis points: the order's minimum is 99.5% of the quote. */
export const XCHAIN_SLIPPAGE_BPS = "50";

/** An order whose own deadline is closer than this is refused: the cash out has to be proven and land first. */
export const XCHAIN_DEADLINE_MARGIN_SEC = 6 * 60 * 60;

/**
 * Right before the proof, a fresh quote is asked for. Its minimum may sit this
 * far under the one the person saw (in basis points) and still go ahead; past
 * that, the new price is shown and they confirm again.
 */
export const XCHAIN_REQUOTE_TOLERANCE_BPS = 50n;

/** What an address looks like there. Relay's destinations are EVM chains and Solana; NEAR Intents adds the rest. */
export type CrossChainKind = NearKind;

export type CrossChainToken = { symbol: string; address: string; decimals: number; logo: string };

export type CrossChainDestination = {
  /** Stable id for the picker and the API: "base-usdc". */
  id: string;
  /** Relay's chain id. 0 for a NEAR Intents destination, whose mark is `chainLogo`. */
  chainId: number;
  chain: string;
  kind: CrossChainKind;
  token: CrossChainToken;
  /** Set when NEAR Intents carries it instead of Relay. */
  via?: "near";
  chainLogo?: string;
  /** The destination chain's explorer page for a transaction. */
  explorerTx: (hash: string) => string;
};

/**
 * A dollar stablecoin at one address, with its decimals written out: 6 on most
 * chains below, but 18 for both USDC and USDT on BNB Chain, so a new
 * destination states its own and never inherits 6.
 */
const usdc = (address: string, decimals: number): CrossChainToken => ({ symbol: "USDC", address, decimals, logo: "/brand/tokens/usdc.png" });
const usdt = (address: string, decimals: number): CrossChainToken => ({ symbol: "USDT", address, decimals, logo: "/brand/tokens/usdt.png" });
const usdg = (address: string, decimals: number): CrossChainToken => ({ symbol: "USDG", address, decimals, logo: "/brand/tokens/usdg.png" });

const bscscanTx = (h: string) => `https://bscscan.com/tx/${h}`;
const xlayerTx = (h: string) => `https://www.oklink.com/x-layer/evm/tx/${h}`;
const arcTx = (explorer: string) => (h: string) => `${explorer}/tx/${h}`;

/**
 * Where a cash out can land instead of its own chain. Checked with live strict
 * quotes on 2026-11-09, on 2026-11-19 for BNB Chain, and on 2026-11-22 for X
 * Layer (from Robinhood Chain USDG, Base USDC and USDT, Ethereum USDC and USDG,
 * to both of its stablecoins). A BNB Chain
 * destination is only Relay delivering to a wallet there: it needs nothing
 * from Gloam's BNB Chain vault, so it is offered whether that vault is on or not.
 */
export const CROSS_CHAIN_DESTINATIONS: readonly CrossChainDestination[] = [
  { id: "base-usdc", chainId: 8453, chain: "Base", kind: "evm", token: usdc("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", 6), explorerTx: (h) => `https://basescan.org/tx/${h}` },
  { id: "ethereum-usdc", chainId: 1, chain: "Ethereum", kind: "evm", token: usdc("0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", 6), explorerTx: (h) => `https://etherscan.io/tx/${h}` },
  { id: "arbitrum-usdc", chainId: 42161, chain: "Arbitrum", kind: "evm", token: usdc("0xaf88d065e77c8cc2239327c5edb3a432268e5831", 6), explorerTx: (h) => `https://arbiscan.io/tx/${h}` },
  { id: "solana-usdc", chainId: SOLANA_RELAY_ID, chain: "Solana", kind: "svm", token: usdc("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", 6), explorerTx: (h) => `https://solscan.io/tx/${h}` },
  // BNB Chain (56): USDT first, the stablecoin most held there. Both have 18 decimals.
  { id: "bnb-usdt", chainId: 56, chain: "BNB Chain", kind: "evm", token: usdt("0x55d398326f99059fF775485246999027B3197955", 18), explorerTx: bscscanTx },
  { id: "bnb-usdc", chainId: 56, chain: "BNB Chain", kind: "evm", token: usdc("0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", 18), explorerTx: bscscanTx },
  // X Layer (196), OKX's chain: USDC and USDG, both 6 decimals. Relay delivers to a wallet there; Gloam has no vault on it.
  { id: "xlayer-usdc", chainId: 196, chain: "X Layer", kind: "evm", token: usdc("0xb6ceceab302e2e4948951ee7843fc24e92933061", 6), explorerTx: xlayerTx },
  { id: "xlayer-usdg", chainId: 196, chain: "X Layer", kind: "evm", token: usdg("0x4ae46a509f6b1d9056937ba4500cb143933d2dc8", 6), explorerTx: xlayerTx },
  // Arc (5042), Circle's stablecoin chain: USDC through its ERC-20, 6 decimals. Only while Arc is on (lib/arc).
  ...(ARC ? [{ id: "arc-usdc", chainId: ARC.chainId, chain: "Arc", kind: "evm" as const, token: usdc(ARC.usdc.address, ARC.usdc.decimals), explorerTx: arcTx(ARC.explorerUrl) }] : []),
];

/**
 * The vault assets that can leave to another chain, by the vault's chain id:
 * stablecoins on chains where Relay takes strict deposit addresses. Addresses
 * as the vaults list them (lib/tokens), compared lowercased. Each states its
 * own decimals: USDT and USDC on BNB Chain have 18, so what the vault pays
 * Relay, the dollar bounds and the order's exact amount are all read in 18 there.
 */
export const CROSS_CHAIN_SOURCES: Readonly<Record<number, readonly { symbol: string; address: string; decimals: number }[]>> = {
  4663: [{ symbol: "USDG", address: "0x5fc5360d0400a0fd4f2af552add042d716f1d168", decimals: 6 }],
  8453: [
    { symbol: "USDC", address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", decimals: 6 },
    { symbol: "USDT", address: "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2", decimals: 6 },
  ],
  1: [
    { symbol: "USDC", address: "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", decimals: 6 },
    { symbol: "USDT", address: "0xdac17f958d2ee523a2206206994597c13d831ec7", decimals: 6 },
    { symbol: "USDG", address: "0xe343167631d89b6ffc58b88d6b7fb0228795491d", decimals: 6 },
    { symbol: "PYUSD", address: "0x6c3ea9036406852006290770bedfcaba0e23a0e8", decimals: 6 },
  ],
  // Elysium: USDC only. HYPE, KNTQ and CLOAK have no strict deposit addresses at Relay.
  99901: [{ symbol: "USDC", address: "0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65", decimals: 6 }],
  // BNB Chain: never its own destination (crossChainDestinations leaves out chain 56).
  56: [
    { symbol: "USDT", address: "0x55d398326f99059ff775485246999027b3197955", decimals: 18 },
    { symbol: "USDC", address: "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", decimals: 18 },
  ],
  // Arc: USDC through its ERC-20 (6 decimals), only while Arc is on. Never its own destination.
  ...(ARC ? { [ARC.chainId]: [{ symbol: "USDC", address: ARC.usdc.address.toLowerCase(), decimals: ARC.usdc.decimals }] } : {}),
  // Arbitrum One: USDC and USDT0 (6 decimals each), only while it is on. Never to arbitrum-usdc
  // from here (crossChainDestinations leaves out the vault's own chain).
  ...(ARBITRUM
    ? {
        [ARBITRUM.chainId]: [
          { symbol: "USDC", address: ARBITRUM.usdc.address.toLowerCase(), decimals: ARBITRUM.usdc.decimals },
          { symbol: "USDT0", address: ARBITRUM.usdt0.address.toLowerCase(), decimals: ARBITRUM.usdt0.decimals },
        ],
      }
    : {}),
};

/**
 * The stablecoins that can leave a private account on Solana for another chain. Kept apart from the
 * vaults' list: a mint is base58, so it is compared exactly, never lowercased.
 */
export const SOLANA_CROSS_CHAIN_SOURCES: readonly { symbol: string; address: string; decimals: number }[] = [
  { symbol: "USDC", address: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", decimals: 6 },
  { symbol: "USDT", address: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", decimals: 6 },
];

/** The asset as a cross-chain source on this chain, or null when it can't leave this way. */
export function crossChainSource(chainId: number, asset: string): { symbol: string; address: string; decimals: number } | null {
  if (chainId === SOLANA_RELAY_ID) return SOLANA_CROSS_CHAIN_SOURCES.find((t) => t.address === asset) ?? null;
  const want = asset.toLowerCase();
  return CROSS_CHAIN_SOURCES[chainId]?.find((t) => t.address === want) ?? null;
}

const nearDestination = (c: NearCoin): CrossChainDestination => ({
  id: `near:${c.id}`,
  chainId: 0,
  chain: c.chain,
  kind: c.kind,
  token: { symbol: c.symbol, address: c.assetId, decimals: c.decimals, logo: c.logo },
  explorerTx: c.explorerTx,
  via: "near",
  chainLogo: c.chainLogo,
});

/** Where NEAR Intents lands a cash out: the coins Relay's list doesn't have. */
export const NEAR_CROSS_CHAIN_DESTINATIONS: readonly CrossChainDestination[] = NEAR_COINS.filter((c) => !c.inOnly).map(nearDestination);

export function nearCrossChainDestination(id: unknown): { coin: NearCoin; destination: CrossChainDestination } | null {
  const coin = NEAR_COINS.find((c) => !c.inOnly && `near:${c.id}` === id);
  return coin ? { coin, destination: nearDestination(coin) } : null;
}

/** Where this asset can land from this chain: every destination on another chain, or none. NEAR Intents' come last, while it is on. */
export function crossChainDestinations(chainId: number, asset: string, near: boolean = NEAR_OUT_ENABLED): CrossChainDestination[] {
  if (!crossChainSource(chainId, asset)) return [];
  const relay = CROSS_CHAIN_DESTINATIONS.filter((d) => d.chainId !== chainId);
  return near && nearVaultAsset(chainId, asset) ? [...relay, ...NEAR_CROSS_CHAIN_DESTINATIONS] : relay;
}

/** One of Relay's destinations by id. Never a NEAR Intents one (nearCrossChainDestination), so Relay's route can't be asked for it. */
export function crossChainDestination(id: unknown): CrossChainDestination | null {
  return CROSS_CHAIN_DESTINATIONS.find((d) => d.id === id) ?? null;
}

const SOLANA_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
/** Solana's all-zero key (the system program): its "zero address". */
const SOLANA_SYSTEM_PROGRAM = "11111111111111111111111111111111";

/**
 * An address that can receive on the destination chain: a 0x wallet, or a Solana address, never the
 * zero address (Solana's system program) or the token itself (its mint on Solana). The token's account
 * is opened for the recipient as its owner, so one opened for the mint or the system program is no
 * one's, and the money in it can't be moved again. A 0x address is also never one of Gloam's own
 * contracts there (crossChainContractProblem): the same list a cash out on the vault's own chain refuses.
 */
export function validCrossChainRecipient(dest: Pick<CrossChainDestination, "kind" | "token" | "chainId" | "chain" | "via">, v: string): boolean {
  if (dest.kind !== "evm" && (dest.via === "near" || dest.kind !== "svm")) return nearAddressProblem(dest.kind, v) === null;
  if (dest.kind === "svm") return SOLANA_ADDRESS.test(v) && v !== SOLANA_SYSTEM_PROGRAM && v !== dest.token.address;
  return isAddress(v) && v.toLowerCase() !== zeroAddress && v.toLowerCase() !== dest.token.address.toLowerCase() && crossChainContractProblem(dest, v) === null;
}

/**
 * Why a 0x recipient on the destination chain is one of Gloam's own contracts there (a vault, new or
 * old, the memo board, a move or swap router, GloamProofStage) or a token it lists, or null. Money
 * Relay delivers there can't come back: the vaults and the board have no way to pay it out, a swap
 * router sends it to the treasury and GloamProofStage passes it to whoever calls next. Null for a
 * Solana destination, which is read from Solana itself.
 */
export function crossChainContractProblem(dest: Pick<CrossChainDestination, "kind" | "chainId" | "chain">, v: string): string | null {
  if (dest.kind !== "evm" || !isAddress(v)) return null;
  return cashOutTargetProblemOn(dest.chainId, v, dest.chain);
}

/**
 * An address on Solana a refund can go to: base58, never the system program (Solana's zero address)
 * or the token's own mint. The route also reads it from Solana (lib/solanaRecipient).
 */
export function validSolanaRefund(v: string, mint: string): boolean {
  return SOLANA_ADDRESS.test(v) && v !== SOLANA_SYSTEM_PROGRAM && v !== mint;
}

/** What the vault pays out of `gross` at `bps`: the same floor(amount * bps / 10_000) fee as ShieldPoolCore. */
export function cashOutNet(gross: bigint, bps: number): bigint {
  const fee = Number.isInteger(bps) && bps > 0 ? (gross * BigInt(bps)) / 10_000n : 0n;
  return gross - fee;
}

const sameAddress = (kind: CrossChainKind, a: unknown, b: string) =>
  typeof a === "string" && (kind === "evm" ? a.toLowerCase() === b.toLowerCase() : a === b);

/** A quote for a cash out to another chain, as the app shows and checks it. */
export type CrossChainQuote = {
  /** Set when NEAR Intents priced it (lib/nearIntents); absent, Relay did. */
  via?: "near";
  requestId: string;
  /** The one-time strict Relay (or NEAR Intents) address the vault pays. The proof is made for it. */
  depositAddress: string;
  /** The vault's chain and asset. */
  sourceChainId: number;
  sourceChain: string;
  asset: string;
  sourceSymbol: string;
  /** What reaches the deposit address, in the asset's raw units: the cash out less the vault's fee. */
  amountIn: string;
  /** Relay's dollar value of amountIn, when it gives one. */
  sendUsd: number | null;
  destination: { id: string; chainId: number; chain: string; symbol: string; logo: string; decimals: number; kind?: CrossChainKind; chainLogo?: string };
  recipient: string;
  /** Where Relay sends a refund on the vault's chain. */
  refundTo: string;
  receive: { amount: string; minimum: string; amountRaw: string; minimumRaw: string };
  /** The route's own fee, in dollars. */
  feeUsd: number;
  timeSec: number;
  /** When the order stops, in Unix seconds. */
  deadline: number;
  /** When the quote was made, in ms. */
  at: number;
};

export type CrossChainAsk = {
  sourceChainId: number;
  asset: string;
  /** Raw units that reach the deposit address. */
  amount: bigint;
  destination: CrossChainDestination;
  recipient: string;
  refundTo: string;
};

/**
 * The body for Relay's /quote/v3: a strict deposit address, exact input, refunds to `refundTo` on this
 * chain. `strict: false` asks for an open address instead, only after Relay said it has no strict ones
 * from this chain (strictNotOffered).
 */
export function crossChainRelayBody(ask: CrossChainAsk, opts: { strict?: boolean } = {}): Record<string, unknown> {
  return {
    // Nobody signs on the source chain: the vault (or the private account on Solana) pays the deposit address.
    user: ask.sourceChainId === SOLANA_RELAY_ID ? ask.refundTo : "0x000000000000000000000000000000000000dEaD",
    recipient: ask.recipient,
    originChainId: ask.sourceChainId,
    destinationChainId: ask.destination.chainId,
    originCurrency: ask.asset,
    destinationCurrency: ask.destination.token.address,
    amount: ask.amount.toString(),
    tradeType: "EXACT_INPUT",
    useDepositAddress: true,
    strict: opts.strict ?? true,
    refundTo: ask.refundTo,
    slippageTolerance: XCHAIN_SLIPPAGE_BPS,
    // Gloam already took its cash-out fee in the vault: no app fee on top.
    // v3 is always asked with Gloam's key, so the order is always tagged for /admin.
    referrer: RELAY_REFERRER,
  };
}

/**
 * Relay refused because it has no strict deposit addresses from this chain ("strict is not supported
 * for this origin chain", as it answered for Tempo), and for no other reason.
 */
export function strictNotOffered(data: unknown): boolean {
  return /\bstrict\b[^.]*\bnot (?:supported|available|enabled)\b/i.test(relayError(data).message);
}

const ERC20_TRANSFER = parseAbi(["function transfer(address to, uint256 amount) returns (bool)"]);

/* eslint-disable @typescript-eslint/no-explicit-any -- Relay's quote JSON is read field by field and checked */
/**
 * Relay's /quote/v3 answer to crossChainRelayBody, checked against what was
 * asked, or why not. Refused unless all of these hold:
 *   - one deposit step with a 0x deposit address (v3's depositAddress.address)
 *     and the quote's request id (top-level in v3);
 *   - its transaction is a plain `transfer(depositAddress, amount)` of the asset on this chain;
 *   - the signed order pays in exactly `amount` of the asset, delivers the
 *     destination token to `recipient` on the destination chain, and refunds on
 *     this chain to `refundTo`;
 *   - the order runs past now plus XCHAIN_DEADLINE_MARGIN_SEC;
 *   - something arrives, at a minimum no higher than the expected amount.
 * From Solana there is no ERC-20 call to read, so the deposit address is a base58 one that is none of
 * the order's other addresses, and the order's own chain names are checked beside the rest.
 */
export function readCrossChainQuote(
  data: any,
  ask: CrossChainAsk,
  now = Date.now()
): { ok: true; quote: CrossChainQuote } | { ok: false; reason: string } {
  const no = (reason: string) => ({ ok: false as const, reason });
  const steps = Array.isArray(data?.steps) ? data.steps : null;
  if (!steps || steps.length !== 1) return no("steps");
  const step = steps[0];
  const depositAddress = relayDepositAddress(step);
  const from: CrossChainKind = ask.sourceChainId === SOLANA_RELAY_ID ? "svm" : "evm";
  if (step?.id !== "deposit") return no("deposit address");
  if (from === "svm") {
    // Never the mint, the system program, or the account the money leaves and is refunded to.
    if (!validSolanaRefund(depositAddress, ask.asset) || depositAddress === ask.refundTo) return no("deposit address");
  } else if (!isAddress(depositAddress) || depositAddress.toLowerCase() === zeroAddress) return no("deposit address");
  const requestId = relayRequestId(data);
  if (!requestId) return no("request id");

  // The transaction Relay expects: the asset, sent to the deposit address, for exactly the amount (v3: the step's own `data`).
  if (from === "evm") {
    const item = relayStepTx(step) as Record<string, any> | null;
    if (!item || Number(item.chainId) !== ask.sourceChainId) return no("transfer chain");
    if (String(item.to ?? "").toLowerCase() !== ask.asset.toLowerCase()) return no("transfer token");
    if (BigInt(item.value ?? 0) !== 0n) return no("transfer value");
    try {
      const call = decodeFunctionData({ abi: ERC20_TRANSFER, data: item.data });
      if (call.functionName !== "transfer") return no("transfer call");
      if (String(call.args[0]).toLowerCase() !== depositAddress.toLowerCase()) return no("transfer recipient");
      if (call.args[1] !== ask.amount) return no("transfer amount");
    } catch {
      return no("transfer call");
    }
  }

  // The order itself, as Relay signed it.
  const order = data?.protocol?.v2?.orderData;
  const input = Array.isArray(order?.inputs) && order.inputs.length === 1 ? order.inputs[0] : null;
  if (!input) return no("order inputs");
  if (!sameAddress(from, input.payment?.currency, ask.asset)) return no("order token");
  if (String(input.payment?.amount ?? "") !== ask.amount.toString()) return no("order amount");
  const refunds = Array.isArray(input.refunds) ? input.refunds : [];
  const refundHere = refunds.find((r: any) => sameAddress(from, r?.currency, ask.asset));
  if (!refundHere || !sameAddress(from, refundHere.recipient, ask.refundTo)) return no("refund address");
  if (from === "svm") {
    // The order names its chains in words. Every refund Relay may make is to the person: here, or in what they receive there.
    if (input.payment?.chainId !== "solana" || refundHere.chainId !== "solana") return no("order chain");
    const other = refunds.filter((r: any) => r !== refundHere);
    if (!other.every((r: any) => sameAddress(ask.destination.kind, r?.recipient, ask.recipient))) return no("refund address");
    const lands = data?.details?.currencyOut?.currency;
    if (Number(lands?.chainId) !== ask.destination.chainId || !sameAddress(ask.destination.kind, lands?.address, ask.destination.token.address)) return no("lands on");
  }
  const output = order?.output;
  const payments = Array.isArray(output?.payments) ? output.payments : [];
  if (payments.length !== 1) return no("order output");
  const pay = payments[0];
  const kind = ask.destination.kind;
  if (!sameAddress(kind, pay?.recipient, ask.recipient)) return no("order recipient");
  if (!sameAddress(kind, pay?.currency, ask.destination.token.address)) return no("order output token");
  if (Array.isArray(output?.calls) && output.calls.length > 0) return no("order calls");
  const deadline = Number(output?.deadline ?? NaN);
  if (!Number.isFinite(deadline) || deadline * 1000 < now + XCHAIN_DEADLINE_MARGIN_SEC * 1000) return no("order deadline");

  // What arrives: the expected amount and the order's minimum.
  const out = data?.details?.currencyOut;
  let expected: bigint;
  let minimum: bigint;
  try {
    expected = BigInt(out?.amount ?? pay?.expectedAmount ?? 0);
    minimum = BigInt(pay?.minimumAmount ?? out?.minimumAmount ?? 0);
  } catch {
    return no("amount out");
  }
  if (expected <= 0n || minimum <= 0n || minimum > expected) return no("amount out");
  // Never more out than in, give or take a cent: a stablecoin route that claims so is misread.
  const decimals = ask.destination.token.decimals;
  const source = crossChainSource(ask.sourceChainId, ask.asset);
  if (!source) return no("source");
  const inUnits = Number(formatUnits(ask.amount, source.decimals));
  if (Number(formatUnits(expected, decimals)) > inUnits * 1.01 + 0.01) return no("amount out");

  const usdIn = Number(data?.details?.currencyIn?.amountUsd ?? NaN);
  // Relay's side of v3's fees: execution, swap and platform (no app fee on a cash out).
  const feeUsd = relayFees(data).relayUsd;
  const d = ask.destination;
  return {
    ok: true,
    quote: {
      requestId,
      depositAddress,
      sourceChainId: ask.sourceChainId,
      sourceChain: relayChainName(ask.sourceChainId),
      asset: ask.asset,
      sourceSymbol: source.symbol,
      amountIn: ask.amount.toString(),
      sendUsd: Number.isFinite(usdIn) ? Math.round(usdIn * 100) / 100 : null,
      destination: { id: d.id, chainId: d.chainId, chain: d.chain, symbol: d.token.symbol, logo: d.token.logo, decimals },
      recipient: ask.recipient,
      refundTo: ask.refundTo,
      receive: {
        amount: formatUnits(expected, decimals),
        minimum: formatUnits(minimum, decimals),
        amountRaw: expected.toString(),
        minimumRaw: minimum.toString(),
      },
      feeUsd: Number.isFinite(feeUsd) ? Math.round(feeUsd * 100) / 100 : 0,
      timeSec: Number(data?.details?.timeEstimate ?? 0) || 0,
      deadline,
      at: now,
    },
  };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** A checked NEAR Intents quote (readNearQuote) in the shape the cash out uses. */
export function nearCrossChainQuote(
  q: NearQuote,
  a: { origin: NearVaultAsset; destination: CrossChainDestination; recipient: string; refundTo: string }
): CrossChainQuote {
  const d = a.destination;
  return {
    via: "near",
    requestId: q.id,
    depositAddress: q.depositAddress,
    sourceChainId: a.origin.chainId,
    sourceChain: a.origin.chain,
    asset: a.origin.address,
    sourceSymbol: a.origin.symbol,
    amountIn: q.amountIn,
    sendUsd: q.usdIn,
    destination: { id: d.id, chainId: d.chainId, chain: d.chain, symbol: d.token.symbol, logo: d.token.logo, decimals: d.token.decimals, kind: d.kind, chainLogo: d.chainLogo },
    recipient: a.recipient,
    refundTo: a.refundTo,
    receive: {
      amount: formatUnits(BigInt(q.amountOut), d.token.decimals),
      minimum: formatUnits(BigInt(q.minOut), d.token.decimals),
      amountRaw: q.amountOut,
      minimumRaw: q.minOut,
    },
    feeUsd: q.feeUsd,
    timeSec: q.timeSec,
    deadline: Math.floor(q.deadline / 1000),
    at: q.at,
  };
}

/**
 * The dollar bounds on what reaches the deposit address, the same as a bridge
 * in. Compared in raw units, never as a float: in 18 decimals (BNB Chain) a wei
 * under a dollar reads as 1.0 once it is a Number.
 */
export function crossChainAmountProblem(amount: bigint, decimals: number): string | null {
  const min = parseUnits(String(BRIDGE_MIN_USD), decimals);
  const max = parseUnits(String(BRIDGE_MAX_USD), decimals);
  if (amount < min || amount > max) {
    return `Cash out ${displayAmountNumber(BRIDGE_MIN_USD)} to ${displayAmountNumber(BRIDGE_MAX_USD)} to another chain at a time.`;
  }
  return null;
}

/**
 * Why this quote must not be used for this cash out, or null when it fits.
 * Checked in the browser before the proof, and again against the proof's own
 * call: the vault pays `to` the cash out's `gross` less the fee at `feeBps`,
 * so `to` must be the quote's deposit address and that net must be exactly
 * the quote's amount, of the same asset on the same chain, for the recipient
 * and refund address the person gave.
 */
export function crossChainProblem(
  q: CrossChainQuote,
  c: { chainId: number; asset: string; gross: bigint; feeBps: number; to: string; destinationId: string; recipient: string; refundTo: string },
  now = Date.now()
): string | null {
  const stale = "The price for the other chain changed. Check it and try again.";
  const near = q.via === "near" ? nearCrossChainDestination(q.destination.id) : null;
  // The two routes never stand in for each other: a "near:" destination is only ever priced by NEAR Intents.
  if ((q.via === "near") !== c.destinationId.startsWith("near:") || (q.via === "near" && !near)) return stale;
  const kind: CrossChainKind = near ? near.coin.kind : q.destination.chainId === SOLANA_RELAY_ID ? "svm" : "evm";
  if (q.sourceChainId !== c.chainId || q.asset.toLowerCase() !== c.asset.toLowerCase()) return stale;
  if (q.destination.id !== c.destinationId) return stale;
  if (!isAddress(q.depositAddress) || q.depositAddress.toLowerCase() !== c.to.toLowerCase()) {
    return "This cash out isn't going to the bridge address it was priced for. Nothing was sent. Try again.";
  }
  if (cashOutNet(c.gross, c.feeBps).toString() !== q.amountIn) {
    return "The amount no longer matches the price for the other chain. Nothing was sent. Try again.";
  }
  if (!sameAddress(kind, q.recipient, c.recipient)) return stale;
  if (q.refundTo.toLowerCase() !== c.refundTo.toLowerCase()) return stale;
  // Relay's orders run for days. A 1Click quote runs two hours, and one paid late is refunded, not filled.
  if (q.deadline * 1000 < now + (near ? NEAR_CASH_OUT_MARGIN_MS : XCHAIN_DEADLINE_MARGIN_SEC * 1000)) return stale;
  return null;
}

/** A fresh quote is fine to use without asking again: its minimum is within XCHAIN_REQUOTE_TOLERANCE_BPS of the one shown. */
export function requoteStillFine(shown: Pick<CrossChainQuote, "receive">, fresh: Pick<CrossChainQuote, "receive">): boolean {
  const was = BigInt(shown.receive.minimumRaw);
  const now = BigInt(fresh.receive.minimumRaw);
  return now * 10_000n >= was * (10_000n - XCHAIN_REQUOTE_TOLERANCE_BPS);
}

/** Relay's own page for an order, where anyone can follow it, refunds included. */
export function relayOrderUrl(requestId: string): string {
  return `https://relay.link/transaction/${requestId}`;
}

/** Ask the app's server for a quote (browser only). */
export async function requestCrossChainQuote(p: {
  network: string;
  asset: string;
  amount: bigint;
  destination: string;
  recipient: string;
  refundTo: string;
  signal?: AbortSignal;
}): Promise<CrossChainQuote> {
  let res: Response;
  try {
    res = await fetch(p.destination.startsWith("near:") ? "/api/near-intents/cash-out" : "/api/cashout/cross-chain", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ network: p.network, asset: p.asset, amount: p.amount.toString(), destination: p.destination, recipient: p.recipient, refundTo: p.refundTo }),
      signal: p.signal,
      cache: "no-store",
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "AbortError") throw e;
    throw new Error("Couldn't reach the bridge. Try again.");
  }
  const json = (await res.json().catch(() => null)) as { ok?: boolean; data?: CrossChainQuote; error?: { message?: string } } | null;
  if (!res.ok || !json?.ok || !json.data) throw new Error(json?.error?.message ?? "Couldn't get a price right now. Try again.");
  return json.data;
}
