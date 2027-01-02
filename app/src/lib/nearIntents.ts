/**
 * NEAR Intents' 1Click API (1click.chaindefuser.com): a second route between
 * Gloam's vaults and other chains, next to Relay (lib/bridge,
 * lib/cashOutCrossChain). It reaches coins Relay doesn't: ZEC, NEAR, LTC and
 * DOGE as well as BTC, SOL and stablecoins. Shared by the browser, the
 * /api/near-intents routes and the self-tests; nothing here touches the network.
 *
 * Off unless NEXT_PUBLIC_NEAR_INTENTS_ENABLED is set: "1" (or true, on, yes)
 * turns on both ways, "in" only bringing money over.
 *
 * How 1Click works: a quote gives a one-time deposit address on the chain the
 * money leaves. Paid exactly, it swaps and pays the recipient on the other
 * chain. Paid short, late, or if the fill would land under the minimum, it
 * sends the money back to the refund address on the chain it came from, less
 * that chain's fee. The answer repeats the request it priced (`quoteRequest`),
 * signed by 1Click, and readNearQuote refuses one that isn't the request made.
 *
 * Bringing money over takes two steps. 1Click has no contract call on an EVM
 * chain (`customRecipientMsg` is NEAR only), and a plain transfer to a vault
 * would be lost, so the stablecoin lands in the person's own wallet and they
 * add it privately from there, as with a Relay deposit address.
 *
 * A cash out is an ordinary unshield whose recipient is the deposit address, as
 * with Relay: the proof fixes that address and the amount.
 *
 * What is public: more than with Relay. The deposit and the payout show on
 * their chains, the swap settles on NEAR, and 1Click's status endpoint takes
 * no key: anyone who has the deposit address (it is on the chain) can read the
 * recipient, the refund address and the amounts. The screens say so
 * (NEAR_PUBLIC_NOTE, NEAR_CASH_OUT_PUBLIC_NOTE). Never call this route
 * anonymous or untraceable.
 *
 * Checked with live quotes on 2026-12-23, no key, nothing sent. $100 each way
 * between USDG on Robinhood Chain, USDC on Base and Ethereum, USDT on BNB Chain
 * and every asset below: 98.7 to 100 came out. Also seen that day: 1Click takes
 * Gloam's own vault as a recipient, intents.near (its own contract) as a NEAR
 * recipient and any text as a fee recipient, so all three are refused here. XRP
 * failed on every route. Elysium and Tempo aren't on 1Click's list: Relay stays
 * the route there. A unified Zcash address (u1) is quoted, but whether the ZEC
 * lands shielded isn't known, so only t1 and t3 are taken.
 */
import { base58, bech32, bech32m } from "@scure/base";
import { formatUnits, isAddress, parseUnits, sha256, zeroAddress } from "viem";
import { BRIDGE_MAX_USD, BRIDGE_MIN_USD, type BridgeAppFee, type BridgeChainKind, type BridgeStage } from "./bridge";
import { amountDown, displayAmount, displayAmountNumber } from "./amountShort";
import { BNB } from "./bnb";
import { cashOutTargetProblemOn } from "./cashOutTarget";
import { validZcashTransparent, zcashRefundProblem } from "./zcashAddress";

// ---------------------------------------------------------------- the switch

export type NearIntentsMode = "off" | "in" | "all";

export function nearIntentsMode(raw: string | undefined): NearIntentsMode {
  const v = raw?.trim().toLowerCase() ?? "";
  if (v === "in") return "in";
  return ["1", "true", "on", "yes"].includes(v) ? "all" : "off";
}

export const NEAR_INTENTS_MODE: NearIntentsMode = nearIntentsMode(process.env.NEXT_PUBLIC_NEAR_INTENTS_ENABLED);
/** Bringing money over through 1Click. */
export const NEAR_IN_ENABLED = NEAR_INTENTS_MODE !== "off";
/** Cashing out through 1Click. */
export const NEAR_OUT_ENABLED = NEAR_INTENTS_MODE === "all";

// ---------------------------------------------------------------- assets

export const NEAR_ONECLICK_API = "https://1click.chaindefuser.com";

/** What an address looks like on a chain. */
export type NearKind = BridgeChainKind | "zec" | "near" | "ltc" | "doge";

/** One end of a swap, as 1Click names it (GET /v0/tokens). */
export type NearSide = {
  assetId: string;
  symbol: string;
  decimals: number;
  chain: string;
  kind: NearKind;
  /** A dollar stablecoin, so its units are checked against 1Click's dollar figure. */
  stable: boolean;
};

export type NearCoin = NearSide & {
  /** Stable id for the picker and the API: "zec". */
  id: string;
  logo: string;
  /** The chain's own mark. */
  chainLogo: string;
  explorerTx: (hash: string) => string;
  /** Not offered as a cash-out destination: Relay already lands it there. */
  inOnly?: boolean;
};

const TOKENS = "/brand/tokens";

/** The coins on other chains, in the order they are offered. Each was quoted live both ways. */
export const NEAR_COINS: readonly NearCoin[] = [
  { id: "zec", assetId: "nep141:zec.omft.near", symbol: "ZEC", decimals: 8, chain: "Zcash", kind: "zec", stable: false, logo: `${TOKENS}/zec.png`, chainLogo: `${TOKENS}/zec.png`, explorerTx: (h) => `https://mainnet.zcashexplorer.app/transactions/${h}` },
  { id: "btc", assetId: "nep141:btc.omft.near", symbol: "BTC", decimals: 8, chain: "Bitcoin", kind: "bvm", stable: false, logo: `${TOKENS}/btc.png`, chainLogo: "/brand/chains/8253038.png", explorerTx: (h) => `https://mempool.space/tx/${h}` },
  { id: "sol", assetId: "nep141:sol.omft.near", symbol: "SOL", decimals: 9, chain: "Solana", kind: "svm", stable: false, logo: `${TOKENS}/sol.png`, chainLogo: "/brand/chains/792703809.png", explorerTx: (h) => `https://solscan.io/tx/${h}` },
  { id: "near", assetId: "nep141:wrap.near", symbol: "NEAR", decimals: 24, chain: "NEAR", kind: "near", stable: false, logo: `${TOKENS}/near.svg`, chainLogo: `${TOKENS}/near.svg`, explorerTx: (h) => `https://nearblocks.io/txns/${h}` },
  { id: "near-usdc", assetId: "nep141:17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1", symbol: "USDC", decimals: 6, chain: "NEAR", kind: "near", stable: true, logo: `${TOKENS}/usdc.png`, chainLogo: `${TOKENS}/near.svg`, explorerTx: (h) => `https://nearblocks.io/txns/${h}` },
  { id: "solana-usdc", assetId: "nep141:sol-5ce3bf3a31af18be40ba30f721101b4341690186.omft.near", symbol: "USDC", decimals: 6, chain: "Solana", kind: "svm", stable: true, logo: `${TOKENS}/usdc.png`, chainLogo: "/brand/chains/792703809.png", explorerTx: (h) => `https://solscan.io/tx/${h}`, inOnly: true },
  { id: "tron-usdt", assetId: "nep141:tron-d28a265909efecdcee7c5028585214ea0b96f015.omft.near", symbol: "USDT", decimals: 6, chain: "Tron", kind: "tvm", stable: true, logo: `${TOKENS}/usdt.png`, chainLogo: "/brand/chains/728126428.png", explorerTx: (h) => `https://tronscan.org/#/transaction/${h}` },
  { id: "ltc", assetId: "nep141:ltc.omft.near", symbol: "LTC", decimals: 8, chain: "Litecoin", kind: "ltc", stable: false, logo: `${TOKENS}/ltc.svg`, chainLogo: `${TOKENS}/ltc.svg`, explorerTx: (h) => `https://litecoinspace.org/tx/${h}` },
  { id: "doge", assetId: "nep141:doge.omft.near", symbol: "DOGE", decimals: 8, chain: "Dogecoin", kind: "doge", stable: false, logo: `${TOKENS}/doge.svg`, chainLogo: `${TOKENS}/doge.svg`, explorerTx: (h) => `https://dogechain.info/tx/${h}` },
];

export function nearCoin(id: unknown): NearCoin | null {
  return NEAR_COINS.find((c) => c.id === id) ?? null;
}

/** A vault's stablecoin that 1Click takes and pays, by the vault's chain id. Addresses lowercased. */
export type NearVaultAsset = NearSide & { chainId: number; address: string };

const vault = (chainId: number, chain: string, symbol: string, address: string, decimals: number, assetId: string): NearVaultAsset => ({
  chainId,
  chain,
  symbol,
  address,
  decimals,
  assetId,
  kind: "evm",
  stable: true,
});

export const NEAR_VAULT_ASSETS: readonly NearVaultAsset[] = [
  vault(4663, "Robinhood Chain", "USDG", "0x5fc5360d0400a0fd4f2af552add042d716f1d168", 6, "nep141:hood-0x5fc5360d0400a0fd4f2af552add042d716f1d168.omft.near"),
  vault(8453, "Base", "USDC", "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", 6, "nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near"),
  vault(1, "Ethereum", "USDC", "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", 6, "nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near"),
  vault(1, "Ethereum", "USDT", "0xdac17f958d2ee523a2206206994597c13d831ec7", 6, "nep141:eth-0xdac17f958d2ee523a2206206994597c13d831ec7.omft.near"),
  // 18 decimals on BNB Chain, for both.
  ...(BNB
    ? [
        vault(56, "BNB Chain", "USDT", "0x55d398326f99059ff775485246999027b3197955", 18, "nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near"),
        vault(56, "BNB Chain", "USDC", "0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d", 18, "nep141:bnb-0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d.omdep.near"),
      ]
    : []),
];

export function nearVaultAsset(chainId: number, address: string): NearVaultAsset | null {
  const want = address.toLowerCase();
  return NEAR_VAULT_ASSETS.find((a) => a.chainId === chainId && a.address === want) ?? null;
}

// ---------------------------------------------------------------- addresses

/** base58check with a 4-byte double-SHA-256 tail: the payload, or null. */
function base58Payload(v: string): Uint8Array | null {
  let raw: Uint8Array;
  try {
    raw = base58.decode(v);
  } catch {
    return null;
  }
  if (raw.length < 5) return null;
  const body = raw.slice(0, -4);
  const sum = sha256(sha256(body, "bytes"), "bytes");
  return raw.slice(-4).every((b, i) => b === sum[i]) ? body : null;
}

const hasVersion = (v: string, versions: readonly number[]) => {
  const body = base58Payload(v);
  return body !== null && body.length === 21 && versions.includes(body[0]!);
};

/** A native SegWit address (BIP 173 and 350) for `hrp`: v0 with 20 or 32 bytes, or v1 (taproot) with 32. */
function validSegwit(v: string, hrp: string): boolean {
  if (v !== v.toLowerCase() || !v.startsWith(`${hrp}1`)) return false;
  for (const codec of [bech32, bech32m]) {
    try {
      const { prefix, words } = codec.decode(v as `${string}1${string}`, 90);
      const version = words[0];
      const program = codec.fromWords(words.slice(1));
      if (prefix !== hrp) return false;
      if (codec === bech32 && version === 0) return program.length === 20 || program.length === 32;
      if (codec === bech32m && version === 1) return program.length === 32;
    } catch {
      /* the other checksum */
    }
  }
  return false;
}

/** Solana's system program: its all-zero key. */
const SOLANA_SYSTEM_PROGRAM = "11111111111111111111111111111111";

function validSolana(v: string): boolean {
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v) || v === SOLANA_SYSTEM_PROGRAM) return false;
  try {
    return base58.decode(v).length === 32;
  } catch {
    return false;
  }
}

const NEAR_NAME = /^(?=.{2,64}$)(?:[a-z\d]+(?:[-_][a-z\d]+)*\.)*[a-z\d]+(?:[-_][a-z\d]+)*$/;

/** A NEAR account: a name under .near or .tg, 64 hex characters, or a 0x one. Whether it exists is not known here. */
export function validNearAccount(v: string): boolean {
  if (/^[0-9a-f]{64}$/.test(v)) return !/^0+$/.test(v);
  if (/^0x[0-9a-f]{40}$/.test(v)) return v !== zeroAddress;
  return NEAR_NAME.test(v) && /\.(near|tg)$/.test(v);
}

/**
 * NEAR accounts that are contracts holding everyone's tokens, not wallets.
 * 1Click quoted a payout to intents.near on 2026-12-23. USDC's contract is a
 * 64-hex account, so it reads like a wallet.
 */
const NEAR_CONTRACTS = new Set([
  "intents.near",
  "wrap.near",
  "omft.near",
  "omdep.near",
  "usdt.tether-token.near",
  "17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1",
]);
const nearContract = (v: string) => NEAR_CONTRACTS.has(v) || /\.(omft|omdep|bridge|intents|tether-token|poa|omni\.hot)\.(near|tg)$/.test(v);

/** Token contracts and mints on Solana and Tron that money must never be sent to as if they were wallets. */
const FAR_TOKENS = new Set([
  "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  "So11111111111111111111111111111111111111112",
  "TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t",
]);

/** What a person calls an address on each chain, for a label and for what to fix. */
export const NEAR_ADDRESS_HINT: Record<Exclude<NearKind, "evm">, { name: string; example: string }> = {
  zec: { name: "Zcash address", example: "t1… or t3…" },
  bvm: { name: "Bitcoin address", example: "bc1…" },
  svm: { name: "Solana address", example: "Your Solana wallet" },
  near: { name: "NEAR account", example: "name.near" },
  tvm: { name: "Tron address", example: "T…" },
  ltc: { name: "Litecoin address", example: "ltc1…" },
  doge: { name: "Dogecoin address", example: "D…" },
};

/**
 * Why `v` can't be paid on this kind of chain, or null when it can. The same
 * rule for a payout and a refund: a mainnet wallet address with its checksum
 * right, never a known token contract. An EVM address is read against its own
 * chain with nearEvmProblem.
 */
export function nearAddressProblem(kind: Exclude<NearKind, "evm">, v: string): string | null {
  const bad = `That isn't a ${NEAR_ADDRESS_HINT[kind].name}. Check it and paste it again.`;
  if (FAR_TOKENS.has(v)) return "That's a token, not a wallet. Enter the wallet's own address.";
  switch (kind) {
    case "zec":
      if (validZcashTransparent(v)) return null;
      return /^(zs1|u1)/i.test(v)
        ? "Use a transparent address, starting with t1 or t3. Shielded and unified addresses aren't taken here yet."
        : (zcashRefundProblem(v) ?? bad);
    case "bvm":
      return validSegwit(v, "bc") || hasVersion(v, [0x00, 0x05]) ? null : bad;
    case "ltc":
      if (validSegwit(v, "ltc") || hasVersion(v, [0x30, 0x32])) return null;
      return hasVersion(v, [0x05]) ? "That could be a Bitcoin address. Use a Litecoin one starting with ltc1, L or M." : bad;
    case "doge":
      return hasVersion(v, [0x1e, 0x16]) ? null : bad;
    case "tvm":
      return hasVersion(v, [0x41]) ? null : bad;
    case "svm":
      return validSolana(v) ? null : bad;
    case "near":
      if (nearContract(v)) return "That's a contract on NEAR, not a wallet. Enter your own account.";
      return validNearAccount(v) ? null : "That isn't a NEAR account. Use one ending in .near, or its 64-character id.";
  }
}

/**
 * Why a 0x address on one of the vaults' chains can't be paid, or null. Never
 * the zero address, a token, or one of Gloam's own contracts: a vault takes no
 * plain transfer, so what lands there is gone. 1Click doesn't check.
 */
export function nearEvmProblem(chainId: number, chain: string, v: string): string | null {
  if (!isAddress(v) || v.toLowerCase() === zeroAddress) return `Paste a 0x address on ${chain}.`;
  return cashOutTargetProblemOn(chainId, v, chain);
}

/** The shape of a deposit address 1Click may hand out for money leaving a chain of this kind. */
function validDeposit(kind: NearKind, v: string): boolean {
  if (kind === "evm") return isAddress(v) && v.toLowerCase() !== zeroAddress;
  // On NEAR it is an implicit account made for the one deposit.
  if (kind === "near") return /^[0-9a-f]{64}$/.test(v) && !nearContract(v);
  return nearAddressProblem(kind, v) === null;
}

// ---------------------------------------------------------------- Gloam's fee

/** What Gloam adds to money brought over: its own share in basis points, and the NEAR Intents account it is credited to. */
export type NearFee = { bps: number; recipient: string };

/**
 * Gloam's fee on money brought over, off unless all three are set: the partner
 * key (1Click owes an app without one nothing), BRIDGE_FEE_BPS, the rate
 * Relay's route uses too, and NEAR_INTENTS_FEE_RECIPIENT. The recipient is an
 * account inside NEAR Intents, where fees build up in the token paid in, so it
 * is its own setting and never BRIDGE_FEE_RECIPIENT. It is checked here because
 * 1Click takes any text and would credit nobody.
 *
 * A cash out adds none, as with Relay: the vault has already taken its fee.
 */
export function nearFeeSetting(env: Record<string, string | undefined>): NearFee | null {
  const bps = Number(env.BRIDGE_FEE_BPS ?? "");
  const recipient = env.NEAR_INTENTS_FEE_RECIPIENT?.trim() ?? "";
  if (!env.NEAR_INTENTS_API_KEY?.trim() || !Number.isInteger(bps) || bps < 1 || bps > 100) return null;
  return validNearAccount(recipient) && !nearContract(recipient) ? { bps, recipient } : null;
}

/**
 * The appFees 1Click takes. With a partner key it keeps half of the fee asked
 * for (and at least its own 0.2%, or 0.01% between stablecoins), so Gloam's
 * share of `bps` is asked for as twice that.
 */
export function nearAppFees(fee: NearFee | null): { recipient: string; fee: number }[] | undefined {
  return fee ? [{ recipient: fee.recipient, fee: fee.bps * 2 }] : undefined;
}

// ---------------------------------------------------------------- the quote

/** Slippage in basis points: the least that lands is this far under the quote. */
export const NEAR_SLIPPAGE_BPS = { stable: 50, coin: 100 } as const;

const HOUR = 60 * 60 * 1000;
/** Chains whose blocks take minutes, so a deposit needs longer to confirm. */
const SLOW: readonly NearKind[] = ["bvm", "ltc", "doge"];

/**
 * How long a deposit has, from the quote. `deadline` is when 1Click starts
 * refunding an unfinished one; `send` is what the person is told, leaving the
 * rest for the chain to confirm it.
 */
export function nearWindow(kind: NearKind): { deadline: number; send: number } {
  return SLOW.includes(kind) ? { deadline: 6 * HOUR, send: 2 * HOUR } : { deadline: 2 * HOUR, send: HOUR };
}

/** A cash out needs this much of the window left before its proof is made. */
export const NEAR_CASH_OUT_MARGIN_MS = HOUR;

export type NearAsk = {
  origin: NearSide;
  destination: NearSide;
  /** Base units of the origin token: exactly what is sent. */
  amount: bigint;
  recipient: string;
  refundTo: string;
  /** Unix ms: when refunds begin. */
  deadline: number;
  fee: NearFee | null;
};

export const nearSlippage = (a: Pick<NearAsk, "origin" | "destination">): number =>
  a.origin.stable && a.destination.stable ? NEAR_SLIPPAGE_BPS.stable : NEAR_SLIPPAGE_BPS.coin;

/** The body for POST /v0/quote: exact input, one deposit address with no memo, both ends on their own chains. */
export function nearQuoteBody(ask: NearAsk) {
  const appFees = nearAppFees(ask.fee);
  return {
    dry: false,
    depositMode: "SIMPLE",
    swapType: "EXACT_INPUT",
    slippageTolerance: nearSlippage(ask),
    originAsset: ask.origin.assetId,
    depositType: "ORIGIN_CHAIN",
    destinationAsset: ask.destination.assetId,
    amount: ask.amount.toString(),
    recipient: ask.recipient,
    recipientType: "DESTINATION_CHAIN",
    refundTo: ask.refundTo,
    refundType: "ORIGIN_CHAIN",
    deadline: new Date(ask.deadline).toISOString(),
    quoteWaitingTimeMs: 3000,
    ...(appFees ? { appFees } : {}),
  };
}

export type NearQuote = {
  /** 1Click's id for the quote. Its status is read by the deposit address. */
  id: string;
  depositAddress: string;
  amountIn: string;
  amountOut: string;
  minOut: string;
  usdIn: number;
  usdOut: number;
  /** Everything between what is sent and what lands, in dollars, Gloam's fee included. */
  feeUsd: number;
  appFee: BridgeAppFee | null;
  /** What a refund costs, in base units of the token sent, when 1Click says. */
  refundFee: string | null;
  /** 1Click's estimate once the deposit confirms, in seconds. */
  timeSec: number;
  /** Unix ms: when refunds begin. */
  deadline: number;
  at: number;
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const units = (v: unknown): bigint | null => (typeof v === "string" && /^\d{1,60}$/.test(v) ? BigInt(v) : null);
function dollars(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}
const cents = (n: number) => Math.round(n * 100) / 100;

/** The fields of the request that decide where money goes and how much, each repeated exactly. */
const BOUND = ["swapType", "depositMode", "slippageTolerance", "originAsset", "depositType", "destinationAsset", "amount", "recipient", "recipientType", "refundTo", "refundType"] as const;

/**
 * 1Click's answer to nearQuoteBody(ask), or why it isn't used. Refused unless:
 *   - it repeats the request made: both assets, the amount, the recipient, the
 *     refund address, the slippage and the deadline, and it isn't a dry one;
 *   - it takes in exactly the amount asked, not a range;
 *   - it carries a deposit address of the right kind for the chain the money
 *     leaves, no memo (one left off would lose the deposit), and a signature,
 *     and that address is neither the recipient nor the refund address;
 *   - something lands, and the minimum is within the slippage asked for;
 *   - a stablecoin's units agree with 1Click's own dollar figure, so a token
 *     read with the wrong decimals is never shown or paid;
 *   - a Gloam fee, when one was asked for, goes to Gloam's account, no higher.
 */
export function readNearQuote(data: unknown, ask: NearAsk, now = Date.now()): { ok: true; quote: NearQuote } | { ok: false; reason: string } {
  const no = (reason: string) => ({ ok: false as const, reason });
  if (!isObj(data) || !isObj(data.quote) || !isObj(data.quoteRequest)) return no("shape");
  const q = data.quote;
  const r = data.quoteRequest;
  const body = nearQuoteBody(ask);
  for (const k of BOUND) if (r[k] !== body[k]) return no(`request ${k}`);
  if (r.dry !== false) return no("request dry");
  if (typeof r.deadline !== "string" || Date.parse(r.deadline) !== ask.deadline) return no("request deadline");

  const amountIn = units(q.amountIn);
  if (amountIn !== ask.amount) return no("amount in");
  const minIn = q.minAmountIn === undefined ? amountIn : units(q.minAmountIn);
  if (minIn !== ask.amount) return no("amount in range");

  const depositAddress = typeof q.depositAddress === "string" ? q.depositAddress : "";
  if (!validDeposit(ask.origin.kind, depositAddress)) return no("deposit address");
  const deposit = depositAddress.toLowerCase();
  if (deposit === ask.recipient.toLowerCase() || deposit === ask.refundTo.toLowerCase()) return no("deposit address");
  if (q.depositMemo) return no("deposit memo");
  if (typeof data.signature !== "string" || !/^ed25519:[1-9A-HJ-NP-Za-km-z]{40,100}$/.test(data.signature)) return no("signature");
  const id = typeof data.correlationId === "string" ? data.correlationId : "";
  if (!/^[A-Za-z0-9-]{8,64}$/.test(id)) return no("id");

  const amountOut = units(q.amountOut);
  const minOut = units(q.minAmountOut);
  if (amountOut === null || minOut === null || amountOut <= 0n || minOut <= 0n || minOut > amountOut) return no("amount out");
  // One unit of room for 1Click's own rounding.
  if (minOut + 1n < (amountOut * BigInt(10_000 - nearSlippage(ask))) / 10_000n) return no("minimum out");

  const usdIn = dollars(q.amountInUsd);
  const usdOut = dollars(q.amountOutUsd);
  if (usdIn === null || usdOut === null) return no("dollar value");
  const offPeg = (side: NearSide, raw: bigint, usd: number) => side.stable && Math.abs(Number(formatUnits(raw, side.decimals)) - usd) > usd * 0.05 + 0.02;
  if (offPeg(ask.origin, amountIn, usdIn) || offPeg(ask.destination, amountOut, usdOut)) return no("units");
  // Never more out than in, past the wobble between two prices: a route that says so is misread.
  if (usdOut > usdIn * 1.03 + 0.05) return no("more out than in");

  let appFee: BridgeAppFee | null = null;
  if (ask.fee) {
    const rows = Array.isArray(r.appFees) ? r.appFees.filter(isObj) : [];
    const mine = rows.filter((f) => f.recipient === ask.fee!.recipient);
    // 1Click repeats Gloam's half of what was asked for.
    const bps = mine.length === 1 ? Number(mine[0]!.fee) : NaN;
    if (!Number.isInteger(bps) || bps < 0 || bps > ask.fee.bps * 2) return no("app fee");
    if (bps > 0) appFee = { bps, usd: cents((usdIn * bps) / 10_000) };
  } else if (Array.isArray(r.appFees) && r.appFees.length > 0) return no("app fee");

  const refundFee = units(q.refundFee);
  return {
    ok: true,
    quote: {
      id,
      depositAddress,
      amountIn: amountIn.toString(),
      amountOut: amountOut.toString(),
      minOut: minOut.toString(),
      usdIn: cents(usdIn),
      usdOut: cents(usdOut),
      feeUsd: Math.max(0, cents(usdIn - usdOut)),
      appFee,
      refundFee: refundFee === null ? null : refundFee.toString(),
      timeSec: Math.max(0, Number(q.timeEstimate) || 0),
      deadline: ask.deadline,
      at: now,
    },
  };
}

/** The dollar bounds on what is sent, the same as Relay's route. */
export function nearUsdProblem(usdIn: number): string | null {
  if (usdIn < BRIDGE_MIN_USD) return `That's about $${usdIn.toFixed(2)}. Send at least $${BRIDGE_MIN_USD} worth.`;
  if (usdIn > BRIDGE_MAX_USD) return `That's about $${displayAmountNumber(usdIn)}. Send at most $${BRIDGE_MAX_USD.toLocaleString("en-US")} worth at a time.`;
  return null;
}

/** `raw` rounded up to the places people type, so "at least" is never short. */
function atLeast(raw: bigint, side: NearSide): string {
  const places = Math.min(side.decimals, side.stable ? 2 : 6);
  const step = 10n ** BigInt(side.decimals - places);
  return formatUnits(((raw + step - 1n) / step) * step, side.decimals);
}

/**
 * 1Click's refusal of a quote ({ message }) in words that say what to change,
 * or null when it gave no reason a person can act on.
 */
export function nearRefusal(message: string, ask: Pick<NearAsk, "origin" | "destination">): string | null {
  const { origin, destination } = ask;
  const low = /amount is too low for bridge, try at least (\d{1,40})/i.exec(message);
  if (low) return `That's too small for this route. It needs at least ${atLeast(BigInt(low[1]!), origin)} ${origin.symbol}.`;
  const least = /minimum swap amount is \$?([\d,]+)/i.exec(message);
  if (least) return `This route starts at $${least[1]}. Try a larger amount.`;
  if (/recipient\b.{0,80}\bnot valid/i.test(message)) return `Check the address on ${destination.chain}.`;
  if (/refundTo\b.{0,80}\bnot valid/i.test(message)) return `Check the refund address on ${origin.chain}.`;
  // What 1Click answers for a NEAR account nobody has opened.
  if (/internal server error/i.test(message) && destination.kind === "near") return "There may be no NEAR account with that name. Check it, or try again in a minute.";
  if (/no (quotes?|route)|not supported|disabled|unavailable/i.test(message)) return `There's no route from ${origin.chain} to ${destination.chain} right now. Try again in a few minutes.`;
  return null;
}

// ---------------------------------------------------------------- where it stands

/** What 1Click's status word means here. An unknown word is no answer. */
export function nearStage(status: unknown): BridgeStage | null {
  switch (status) {
    case "PENDING_DEPOSIT":
    case "INCOMPLETE_DEPOSIT":
      return "waiting";
    case "KNOWN_DEPOSIT_TX":
    case "PROCESSING":
      return "moving";
    case "SUCCESS":
      return "done";
    case "REFUNDED":
      return "refunded";
    case "FAILED":
      return "failed";
    default:
      return null;
  }
}

/** `short`: how much arrived when it was less than asked for, in whole units of the token sent. */
export type NearStatus = { stage: BridgeStage; outTx: string | null; short: string | null };

/**
 * GET /v0/status for one deposit address, cut down to what a screen needs. The
 * recipient, the refund address and the amounts 1Click also returns are left
 * out: Gloam's server never repeats them. Null when it is about another address.
 */
export function readNearStatus(data: unknown, depositAddress: string): NearStatus | null {
  if (!isObj(data)) return null;
  const stage = nearStage(data.status);
  const quoted = isObj(data.quoteResponse) && isObj(data.quoteResponse.quote) ? data.quoteResponse.quote.depositAddress : null;
  if (!stage || typeof quoted !== "string" || quoted.toLowerCase() !== depositAddress.toLowerCase()) return null;
  const d = isObj(data.swapDetails) ? data.swapDetails : {};
  const first = Array.isArray(d.destinationChainTxHashes) && isObj(d.destinationChainTxHashes[0]) ? d.destinationChainTxHashes[0].hash : null;
  const got = d.depositedAmountFormatted;
  return {
    stage,
    outTx: typeof first === "string" && /^[A-Za-z0-9]{32,100}$/.test(first) ? first : null,
    short: data.status === "INCOMPLETE_DEPOSIT" && typeof got === "string" && /^\d+(\.\d+)?$/.test(got) ? got : null,
  };
}

/** A deposit address of any chain offered here: what the status route takes. */
export function anyDepositAddress(v: string): boolean {
  return (["evm", "zec", "bvm", "svm", "near", "tvm", "ltc", "doge"] as const).some((k) => validDeposit(k, v));
}

/** NEAR Intents' own page for a deposit, where anyone can follow it. */
export function nearOrderUrl(depositAddress: string): string {
  return `https://explorer.near-intents.org/transactions/${encodeURIComponent(depositAddress)}`;
}

// ---------------------------------------------------------------- what the screens say

/** Under the form that brings money over. */
export const NEAR_PUBLIC_NOTE =
  "This part is public. Anyone with the deposit address can look up the amount, your wallet and your refund address. What you do after you add it privately stays private.";

/** On a cash out through this route, before it is sent. */
export const NEAR_CASH_OUT_PUBLIC_NOTE =
  "This route is public. The vault's payment shows a one-time address, and anyone can look up where it went and your refund wallet from it.";

/** Beside "Hide my wallet" on this route: the relay hides the sender, not the refund wallet. */
export const NEAR_HIDE_WALLET_LINE = "Gloam sends it for you, so your wallet isn't the sender. This route still shows it as the refund wallet.";

/** In place of CASH_OUT_LINE: a refund wallet that also made the deposit can be matched to it. */
export const NEAR_CASH_OUT_LINE = "Cashing out is public. If your refund wallet made the deposit, someone could link the two.";

/**
 * A caution for a payout on Bitcoin or Zcash, else null. NEAR Intents pays
 * those out of many people's deposits at once, and its own docs say an
 * exchange may hold such a deposit for review.
 */
export function nearExchangeNote(kind: NearKind): string | null {
  return kind === "bvm" || kind === "zec" ? "Use your own wallet. An exchange may hold a payment that arrives this way." : null;
}

/** An amount on this route: a stablecoin to two places, a coin to six, always cut down. */
export function nearAmount(raw: bigint | string, side: Pick<NearSide, "decimals" | "stable">): string {
  const v = BigInt(raw);
  return side.stable ? displayAmount(v, side.decimals) : amountDown(v, side.decimals, 6);
}

/** "About 8 min after Zcash confirms it", from 1Click's estimate. */
export function nearArrives(timeSec: number, chain: string): string {
  if (timeSec > 0 && timeSec < 60) return `Under a minute after ${chain} confirms it`;
  return `About ${Math.max(1, Math.round(timeSec / 60))} min after ${chain} confirms it`;
}

/** What the QR code holds: a payment request with the amount where wallets read one, else the address alone. */
export function nearPaymentText(coin: Pick<NearCoin, "id" | "decimals">, depositAddress: string, amountRaw: string): string {
  const scheme = coin.id === "zec" ? "zcash" : coin.id === "btc" ? "bitcoin" : null;
  return scheme ? `${scheme}:${depositAddress}?amount=${formatUnits(BigInt(amountRaw), coin.decimals)}` : depositAddress;
}

/** A typed amount in base units, or null when it isn't a plain amount the token can hold. */
export function nearUnits(text: string, decimals: number): bigint | null {
  if (!/^\d{1,15}(\.\d+)?$/.test(text)) return null;
  // viem rounds extra places away; a deposit is never rounded.
  if ((text.split(".")[1] ?? "").length > decimals) return null;
  const v = parseUnits(text, decimals);
  return v > 0n ? v : null;
}

// ---------------------------------------------------------------- bringing money over

/** A quote for money brought over, as the panel shows it. */
export type NearInQuote = NearQuote & {
  coin: string;
  /** Where it lands: the vault's chain and stablecoin, in the person's own wallet. */
  chainId: number;
  chain: string;
  symbol: string;
  decimals: number;
  recipient: string;
  refundTo: string;
  /** Unix ms: send before this. */
  sendBy: number;
};

/** Why a quote from Gloam's server isn't the one this form asked for, or null. Checked in the browser before the address shows. */
export function nearInProblem(
  q: NearInQuote,
  c: { coin: string; amount: bigint; chainId: number; recipient: string; refundTo: string },
  now = Date.now()
): string | null {
  const coin = nearCoin(q.coin);
  if (!coin || q.coin !== c.coin || q.chainId !== c.chainId || q.amountIn !== c.amount.toString()) return "The price didn't match. Try again.";
  if (q.recipient.toLowerCase() !== c.recipient.toLowerCase() || q.refundTo !== c.refundTo) return "The price didn't match. Try again.";
  if (!validDeposit(coin.kind, q.depositAddress) || q.sendBy <= now) return "The price didn't match. Try again.";
  return null;
}

type KV = { getItem(k: string): string | null; setItem(k: string, v: string): void; removeItem(k: string): void };

export const nearTransferKey = (chainId: number, wallet: string) => `gloam:near-in:v1:${chainId}:${wallet.toLowerCase()}`;
/** An address shown this long ago is no longer picked up again. 1Click keeps it for three days past the deadline. */
export const NEAR_TRANSFER_KEPT_MS = 3 * 24 * HOUR;

/** The transfer this browser was following, so a closed sheet or tab picks it up again. Anything malformed is none. */
export function loadNearTransfer(store: KV | null, key: string, now = Date.now()): NearInQuote | null {
  try {
    const t = JSON.parse(store?.getItem(key) ?? "null") as NearInQuote | null;
    const coin = nearCoin(t?.coin);
    if (!t || !coin || !validDeposit(coin.kind, String(t.depositAddress))) return null;
    const whole = [t.amountIn, t.amountOut, t.minOut].every((v) => units(v) !== null);
    const worded = [t.chain, t.symbol, t.recipient, t.refundTo].every((v) => typeof v === "string" && v !== "");
    const counted = [t.chainId, t.decimals, t.usdIn, t.usdOut, t.feeUsd, t.timeSec, t.sendBy, t.at].every((v) => typeof v === "number" && Number.isFinite(v));
    return whole && worded && counted && now - t.at < NEAR_TRANSFER_KEPT_MS ? t : null;
  } catch {
    return null;
  }
}

export function saveNearTransfer(store: KV | null, key: string, q: NearInQuote | null): void {
  try {
    if (q) store?.setItem(key, JSON.stringify(q));
    else store?.removeItem(key);
  } catch {
    // private mode or full storage: the money still lands in the wallet
  }
}
