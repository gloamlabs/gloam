/**
 * Circle's CCTP V2, the parts that are the same whatever chain Gloam's end is
 * on: the chains it serves and Circle's contracts there, the burn message, the
 * fees, Circle's forwarding hook, and what its attestation API answers. Shared
 * by Starknet (lib/starknetPrivacy/cctp, cctpOut) and Stellar
 * (lib/stellarPrivate/cctp), so a rule about where money may go is written
 * once. Pure, and loads no chain's library. Checked by
 * scripts/selftest-starknet-cctp*.mts and selftest-stellar-cctp.mts.
 */
import { cashOutTargetProblemOn } from "./cashOutTarget";

/** The message header's version and the burn message body's version (CCTP V2). */
export const CCTP_MESSAGE_VERSION = 1;
export const CCTP_BODY_VERSION = 1;

/** Circle's finality thresholds: 1000 is a fast transfer, 2000 a standard one. */
export const CCTP_FAST = 1000;
export const CCTP_STANDARD = 2000;

/** Where the message body starts in a message, and the burn body's fixed part (CCTP technical guide). */
const HEADER_BYTES = 148;
const BODY_FIXED_BYTES = 228;
/** An attestation is one or more 65-byte signatures; Starknet's transmitter wanted 2 of 2 attesters on 2026-11-27. */
export const CCTP_SIGNATURE_BYTES = 65;
export const CCTP_MAX_SIGNATURES = 4;

/** TokenMessengerV2 and MessageTransmitterV2 on every EVM chain below (Circle's contract addresses page, 2026-11-27). */
export const EVM_TOKEN_MESSENGER_V2 = "0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d";
export const EVM_MESSAGE_TRANSMITTER_V2 = "0x81D40F21F12A8F0E3252Bccb954D722d4c464B64";
/** The same two on every EVM testnet (Circle's contract addresses page; read on Base Sepolia, Ethereum Sepolia and Arc testnet on 2026-12-23). */
export const EVM_TESTNET_TOKEN_MESSENGER_V2 = "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA";
export const EVM_TESTNET_MESSAGE_TRANSMITTER_V2 = "0xE737e5cEBEEBa77EFE34D4aa090756590b1CE275";
/** Solana's TokenMessengerMinterV2 program as bytes32 (what Starknet's minter has for domain 5, read 2026-11-27). */
const SOLANA_TOKEN_MESSENGER = "0xa65fc81d0fefa8860cb3b83f089b0224be8a6687b7ae49f594c0b9b4d7e93893";

export type CctpSource = {
  /** The chain id Gloam's bridge lists it under (lib/bridge BRIDGE_CHAINS). */
  chainId: number;
  name: string;
  kind: "evm" | "svm";
  domain: number;
  /** Circle's native USDC there (an EVM address, or a Solana mint as bytes32). */
  usdc: string;
  /** Its TokenMessengerV2 as bytes32: the message's sender, checked before the relay sends. */
  messenger: string;
  /**
   * Fast transfer (minFinalityThreshold 1000, a small fee). Chains where
   * Circle's standard attestation is already quick have none: those burn at
   * 2000, with no fee.
   */
  fast: boolean;
  /** Circle's typical time to sign, in seconds, the way Gloam burns there (Circle's finality page, 2026-11-27). */
  attestSeconds: number;
};

const evm = (chainId: number, name: string, domain: number, usdc: string, fast: boolean, attestSeconds: number, messenger = EVM_TOKEN_MESSENGER_V2): CctpSource => ({
  chainId,
  name,
  kind: "evm",
  domain,
  usdc: usdc.toLowerCase(),
  messenger: evmToBytes32(messenger),
  fast,
  attestSeconds,
});

/**
 * Where money can come from, in the order lists show them: the chains Gloam's
 * bridge lists with Circle's native USDC (lib/bridge) that CCTP V2 serves.
 * BNB Chain is CCTP for USYC only; Robinhood Chain, Tempo and Elysium have no
 * CCTP: they need a first hop to a CCTP chain (Relay to Base).
 */
export const CCTP_SOURCES: readonly CctpSource[] = [
  evm(8453, "Base", 6, "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", true, 8),
  evm(1, "Ethereum", 0, "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48", true, 20),
  { chainId: 792703809, name: "Solana", kind: "svm", domain: 5, usdc: "0xc6fa7af3bedbad3a3d65f36aabc97431b1bbe4c2d2f6e0e47ca60203452f5d61", messenger: SOLANA_TOKEN_MESSENGER, fast: true, attestSeconds: 2 },
  evm(42161, "Arbitrum", 3, "0xaf88d065e77c8cc2239327c5edb3a432268e5831", true, 8),
  evm(10, "Optimism", 2, "0x0b2c639c533813f4aa9d7837caf62653d097ff85", true, 8),
  evm(137, "Polygon", 7, "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359", false, 8),
  evm(43114, "Avalanche", 1, "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e", false, 8),
  evm(130, "Unichain", 10, "0x078d782b760474a361dda0af3839290b0ef57ad6", true, 8),
  evm(480, "World Chain", 14, "0x79a02482a880bce3f13e09da970dc34db4cd24d1", true, 8),
  evm(59144, "Linea", 11, "0x176211869ca2b568f2a7d4ee941e073a821ee1ff", true, 8),
  evm(143, "Monad", 15, "0x754704bc059f8c67012fed69bc8a327a5aafb603", false, 5),
  evm(999, "HyperEVM", 19, "0xb88339cb7199b77e23db6e890353e22632ba630f", false, 5),
  evm(146, "Sonic", 13, "0x29219dd400f2bf60e5a23d13be72b486d4038894", false, 8),
  evm(196, "X Layer", 37, "0xb6ceceab302e2e4948951ee7843fc24e92933061", true, 8),
];

/** Arc testnet's, which the pickers leave out until Arc is on (components/app/StellarBridgeParts). */
export const ARC_TESTNET_DOMAIN = 26;

/** The testnets Gloam moves test USDC between and Stellar testnet (Circle's sandbox attests them). */
export const CCTP_TESTNETS: readonly CctpSource[] = [
  evm(84532, "Base Sepolia", 6, "0x036cbd53842c5426634e7929541ec2318f3dcf7e", true, 8, EVM_TESTNET_TOKEN_MESSENGER_V2),
  evm(11155111, "Ethereum Sepolia", 0, "0x1c7d4b196cb0c7b01d743fbc6116a902379c7238", true, 20, EVM_TESTNET_TOKEN_MESSENGER_V2),
  evm(5042002, "Arc testnet", ARC_TESTNET_DOMAIN, "0x3600000000000000000000000000000000000000", false, 8, EVM_TESTNET_TOKEN_MESSENGER_V2),
];

/** The TokenMessengerV2 a burn on an EVM `source` calls. */
export function evmMessenger(source: Pick<CctpSource, "kind" | "messenger">): `0x${string}` {
  if (source.kind !== "evm") throw new Error("Not an EVM network.");
  return `0x${source.messenger.slice(-40)}`;
}

export function cctpSourceByDomain(domain: number): CctpSource | null {
  return CCTP_SOURCES.find((s) => s.domain === domain) ?? null;
}

export function cctpSourceByChain(chainId: number): CctpSource | null {
  return CCTP_SOURCES.find((s) => s.chainId === chainId) ?? null;
}

/** Solana's MessageTransmitterV2 program (CCTPV2Sm4AdWt5296sk4P66VBZ7bEhcARwFaaS9YPbeC) as bytes32. */
const SOLANA_MESSAGE_TRANSMITTER = "0xa65fc81ce19edcd2d2c340b02fa61be1d5badde1592833ddf92009d8cf685455";

/**
 * Whether `recipient` (an address, or CCTP's bytes32) is one a cash out to
 * `dest` must never mint to: nothing, the USDC there (Circle mints it), or
 * Circle's TokenMessengerV2 or MessageTransmitterV2 there. No one can move USDC
 * out of any of them again. The same refusal a cash out to another chain makes
 * through Relay (lib/cashOutCrossChain validCrossChainRecipient), plus Circle's
 * own contracts (17 December sweep: Base's USDC contract was taken as a
 * recipient). The pages, the client and the relay (cctpOut checkCctpBurn) ask.
 */
export function cctpRecipientRefused(dest: Pick<CctpSource, "kind" | "usdc" | "messenger" | "chainId" | "name">, recipient: string | bigint): boolean {
  return cctpRecipientProblem(dest, recipient) !== null;
}

/**
 * What a cash out to `recipient` on `dest` is told when cctpRecipientRefused, or
 * null when it may go there. On an EVM chain that also takes in Gloam's own
 * contracts there (a vault, new or old, the memo board, a move or swap router,
 * GloamProofStage) and the tokens Gloam lists: the list a cash out on a vault's
 * own chain refuses, which this path skipped (GodwinXbt, 17 December 2026).
 */
export function cctpRecipientProblem(dest: Pick<CctpSource, "kind" | "usdc" | "messenger" | "chainId" | "name">, recipient: string | bigint): string | null {
  let v: bigint;
  try {
    v = BigInt(recipient);
  } catch {
    return `That isn't an address on ${dest.name}.`;
  }
  const contracts = dest.kind === "evm" ? [dest.usdc, EVM_TOKEN_MESSENGER_V2, EVM_MESSAGE_TRANSMITTER_V2, EVM_TESTNET_TOKEN_MESSENGER_V2, EVM_TESTNET_MESSAGE_TRANSMITTER_V2] : [dest.usdc, dest.messenger, SOLANA_MESSAGE_TRANSMITTER];
  if (v === 0n || contracts.some((c) => BigInt(c) === v)) return cctpContractMessage(dest.name);
  if (dest.kind === "evm" && v < 1n << 160n) return cashOutTargetProblemOn(dest.chainId, `0x${v.toString(16).padStart(40, "0")}`, dest.name);
  return null;
}

/** What a cash out to USDC's own contract or Circle's on `chain` is told. */
export function cctpContractMessage(chain: string): string {
  return `That's the USDC or Circle contract on ${chain}, not a wallet. USDC sent there could never be moved.`;
}

/** The finality threshold Gloam burns with on `source`. */
export function burnFinality(source: Pick<CctpSource, "fast">): number {
  return source.fast ? CCTP_FAST : CCTP_STANDARD;
}

// ------------------------------------------------------------------ bytes

const HEX = /^0x[0-9a-fA-F]*$/;

export function hexToBytes(h: string): Uint8Array {
  if (!HEX.test(h) || h.length % 2 !== 0) throw new Error("Not hex bytes.");
  const out = new Uint8Array((h.length - 2) / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 + i * 2, 4 + i * 2), 16);
  return out;
}

export function bytesToHex(b: Uint8Array): string {
  return "0x" + Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
}

const big = (b: Uint8Array): bigint => (b.length ? BigInt(bytesToHex(b)) : 0n);
const u32 = (b: Uint8Array, at: number): number => ((b[at]! << 24) >>> 0) + (b[at + 1]! << 16) + (b[at + 2]! << 8) + b[at + 3]!;
const b32 = (b: Uint8Array, at: number): string => bytesToHex(b.subarray(at, at + 32));

/** An EVM address as CCTP's bytes32 (left padded). */
export function evmToBytes32(address: string): string {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error("Not an EVM address.");
  return "0x" + address.slice(2).toLowerCase().padStart(64, "0");
}

/** The same 32 bytes, any case or padding. */
export function sameBytes32(a: string | bigint, b: string | bigint): boolean {
  try {
    return BigInt(a) === BigInt(b);
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ the message

export type CctpBurnMessage = {
  version: number;
  sourceDomain: number;
  destinationDomain: number;
  /** bytes32, hex. Circle sets it when it signs. */
  nonce: string;
  sender: string;
  recipient: string;
  destinationCaller: string;
  minFinalityThreshold: number;
  finalityThresholdExecuted: number;
  body: {
    version: number;
    burnToken: string;
    mintRecipient: string;
    amount: bigint;
    messageSender: string;
    maxFee: bigint;
    feeExecuted: bigint;
    /** The destination block it must be received before (0: none). Circle can sign it again (reattest). */
    expirationBlock: bigint;
    hookData: string;
  };
};

/** A CCTP V2 burn message, or null when it isn't one exactly (the technical guide's layout). */
export function decodeBurnMessage(message: string | Uint8Array): CctpBurnMessage | null {
  let b: Uint8Array;
  try {
    b = typeof message === "string" ? hexToBytes(message) : message;
  } catch {
    return null;
  }
  if (b.length < HEADER_BYTES + BODY_FIXED_BYTES) return null;
  const body = b.subarray(HEADER_BYTES);
  return {
    version: u32(b, 0),
    sourceDomain: u32(b, 4),
    destinationDomain: u32(b, 8),
    nonce: b32(b, 12),
    sender: b32(b, 44),
    recipient: b32(b, 76),
    destinationCaller: b32(b, 108),
    minFinalityThreshold: u32(b, 140),
    finalityThresholdExecuted: u32(b, 144),
    body: {
      version: u32(body, 0),
      burnToken: b32(body, 4),
      mintRecipient: b32(body, 36),
      amount: big(body.subarray(68, 100)),
      messageSender: b32(body, 100),
      maxFee: big(body.subarray(132, 164)),
      feeExecuted: big(body.subarray(164, 196)),
      expirationBlock: big(body.subarray(196, 228)),
      hookData: bytesToHex(body.subarray(228)),
    },
  };
}

/**
 * The bytes of a burn message, decodeBurnMessage's inverse. For self-tests and
 * the fork e2e, which stands in for Circle (it fills in the nonce, the fee and
 * the finality Circle sets when it signs).
 */
export function encodeBurnMessage(m: CctpBurnMessage): string {
  const w32 = (v: number) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
  const w256 = (v: string | bigint) => {
    const h = BigInt(v).toString(16).padStart(64, "0");
    if (h.length > 64) throw new Error("More than 32 bytes.");
    return Array.from(hexToBytes("0x" + h));
  };
  const hook = Array.from(hexToBytes(m.body.hookData));
  return bytesToHex(
    Uint8Array.from([
      ...w32(m.version),
      ...w32(m.sourceDomain),
      ...w32(m.destinationDomain),
      ...w256(m.nonce),
      ...w256(m.sender),
      ...w256(m.recipient),
      ...w256(m.destinationCaller),
      ...w32(m.minFinalityThreshold),
      ...w32(m.finalityThresholdExecuted),
      ...w32(m.body.version),
      ...w256(m.body.burnToken),
      ...w256(m.body.mintRecipient),
      ...w256(m.body.amount),
      ...w256(m.body.messageSender),
      ...w256(m.body.maxFee),
      ...w256(m.body.feeExecuted),
      ...w256(m.body.expirationBlock),
      ...hook,
    ])
  );
}

/** What the mint puts in the recipient's account: the amount less Circle's fee. */
export function mintedAmount(m: Pick<CctpBurnMessage, "body">): bigint {
  const v = m.body.amount - m.body.feeExecuted;
  return v > 0n ? v : 0n;
}

// ------------------------------------------------------------------ fees

/** Circle's fee API gives basis points, maybe with decimals (1.3): as hundredths of a basis point. */
export function feeCentiBps(bps: number): bigint {
  if (!Number.isFinite(bps) || bps < 0 || bps > 100) throw new Error("The transfer fee is out of range.");
  return BigInt(Math.round(bps * 100));
}

/** Circle's fast transfer fee on `amount` at `bps`, rounded up (what the mint takes, at most). */
export function circleFee(amount: bigint, bps: number): bigint {
  const c = feeCentiBps(bps);
  return c === 0n ? 0n : (amount * c + 999_999n) / 1_000_000n;
}

/**
 * The maxFee Gloam burns with: Circle's fee with a 20% margin (Circle's own
 * advice), at least 1 base unit when there is a fee. A higher maxFee costs
 * nothing: the mint takes only the fee Circle executes. A standard transfer
 * (fast false) has none.
 */
export function burnMaxFee(amount: bigint, bps: number, fast: boolean): bigint {
  if (!fast) return 0n;
  const fee = circleFee(amount, bps);
  if (fee === 0n) return 0n;
  const withMargin = (fee * 120n + 99n) / 100n;
  return withMargin < amount ? withMargin : amount - 1n;
}

/** Circle's fee API row for a threshold (GET /v2/burn/USDC/fees/{src}/{dst}). */
export function feeBpsFrom(json: unknown, threshold: number): number | null {
  if (!Array.isArray(json)) return null;
  const row = json.find((r) => (r as { finalityThreshold?: unknown })?.finalityThreshold === threshold) as { minimumFee?: unknown } | undefined;
  const v = Number(row?.minimumFee);
  return Number.isFinite(v) && v >= 0 && v <= 100 ? v : null;
}

// ------------------------------------------------------------------ Circle's attestation API

export type IrisMessage =
  | { status: "pending" }
  | { status: "complete"; message: string; attestation: string; nonce: string; decoded: CctpBurnMessage };

/**
 * The message from Iris (GET /v2/messages/{domain}?transactionHash=) that goes
 * to domain `toDomain`, or pending while Circle hasn't signed it. Null when the answer
 * has no such message (a burn to another chain, or not a burn).
 */
export function irisMessageFrom(json: unknown, toDomain: number): IrisMessage | null {
  const list = (json as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(list)) return null;
  for (const raw of list) {
    const m = raw as { message?: unknown; attestation?: unknown; status?: unknown; decodedMessage?: { destinationDomain?: unknown } | null };
    const message = typeof m.message === "string" && HEX.test(m.message) && m.message.length > 2 ? m.message : null;
    const decoded = message ? decodeBurnMessage(message) : null;
    if (!decoded) {
      // Before Circle signs, the message is "0x"; its decoded form, when Iris gives one, says where it goes.
      const to = m.decodedMessage?.destinationDomain;
      if (m.status !== "complete" && (to === undefined || to === null || Number(to) === toDomain)) return { status: "pending" };
      continue;
    }
    if (decoded.destinationDomain !== toDomain) continue;
    const attestation = typeof m.attestation === "string" ? m.attestation : "";
    const signed = m.status === "complete" && validAttestation(attestation);
    // Before Circle signs, the message's nonce is still zero; it is the signed message that counts.
    if (!signed || BigInt(decoded.nonce) === 0n) return { status: "pending" };
    return { status: "complete", message: message!.toLowerCase(), attestation: attestation.toLowerCase(), nonce: decoded.nonce, decoded };
  }
  return null;
}

export function validAttestation(a: string): boolean {
  if (!HEX.test(a) || a.length % 2 !== 0) return false;
  const n = (a.length - 2) / 2;
  return n > 0 && n % CCTP_SIGNATURE_BYTES === 0 && n / CCTP_SIGNATURE_BYTES <= CCTP_MAX_SIGNATURES;
}

// ------------------------------------------------------------------ the EVM burn

/** TokenMessengerV2's burns and USDC's two reads and approve, as viem's parseAbi takes them. */
export const EVM_CCTP_ABI = [
  "function depositForBurn(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold)",
  "function depositForBurnWithHook(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold, bytes hookData)",
  "function balanceOf(address owner) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
  "function approve(address spender, uint256 amount) returns (bool)",
] as const;

export const ZERO_BYTES32 = "0x" + "0".repeat(64);

// ------------------------------------------------------------------ cashing out through Circle's Forwarding Service

/** Circle's Forwarding Service hook, version 0 with no extra data: "cctp-forward", version 0, length 0. */
export const FORWARD_HOOK = "0x636374702d666f72776172640000000000000000000000000000000000000000";

/**
 * Where a cash out can go: every chain Gloam brings money in from, each one a
 * Forwarding Service destination (Circle's supported chains page; its fee API
 * answered for each from Starknet, Solana on 2026-11-30). On Solana the
 * recipient is the wallet's USDC token account, opened by Circle when it has
 * none (cctpOutSolana).
 */
export const CCTP_DESTINATIONS: readonly CctpSource[] = CCTP_SOURCES;

/**
 * Circle's forwarding hook: "cctp-forward" in 24 bytes, version 0, then the
 * length of Circle's own data. With a Solana owner it is the 65-byte form that
 * asks Circle to open the owner's USDC token account first (flag 1, then the
 * owner's 32 bytes); without, the static 32 bytes (FORWARD_HOOK).
 */
export function forwardHook(setupOwner?: Uint8Array | null): Uint8Array {
  if (!setupOwner) return hexToBytes(FORWARD_HOOK);
  if (setupOwner.length !== 32) throw new Error("A Solana owner is 32 bytes.");
  const out = new Uint8Array(65);
  out.set(hexToBytes(FORWARD_HOOK).subarray(0, 28), 0);
  out[31] = 33;
  out[32] = 1;
  out.set(setupOwner, 33);
  return out;
}

/** A hook as forwardHook writes it: which form, and the owner when it asks Circle to open an account. Null for anything else. */
export function readForwardHook(b: Uint8Array): { setupOwner: Uint8Array | null } | null {
  const head = hexToBytes(FORWARD_HOOK);
  if (b.length === 32) return b.every((x, i) => x === head[i]) ? { setupOwner: null } : null;
  if (b.length !== 65) return null;
  for (let i = 0; i < 28; i++) if (b[i] !== head[i]) return null;
  if (b[28] !== 0 || b[29] !== 0 || b[30] !== 0 || b[31] !== 33 || b[32] !== 1) return null;
  const owner = b.slice(33, 65);
  return owner.some((x) => x !== 0) ? { setupOwner: owner } : null;
}

export function cctpDestinationByDomain(domain: number): CctpSource | null {
  return CCTP_DESTINATIONS.find((s) => s.domain === domain) ?? null;
}

export function cctpDestinationByChain(chainId: number): CctpSource | null {
  return CCTP_DESTINATIONS.find((s) => s.chainId === chainId) ?? null;
}

/** Circle's forwarding fee row for a route (GET /v2/burn/USDC/fees/{source}/{d}?forward=true), base units. */
export type ForwardFee = { low: bigint; med: bigint; high: bigint };

export function forwardFeeFrom(json: unknown, threshold = CCTP_FAST): ForwardFee | null {
  if (!Array.isArray(json)) return null;
  const row = json.find((r) => (r as { finalityThreshold?: unknown })?.finalityThreshold === threshold) as { forwardFee?: { low?: unknown; med?: unknown; high?: unknown } } | undefined;
  const f = row?.forwardFee;
  try {
    const out = { low: BigInt(f?.low as number), med: BigInt(f?.med as number), high: BigInt(f?.high as number) };
    return out.low >= 0n && out.med >= out.low && out.high >= out.med && out.high < 100_000_000n ? out : null;
  } catch {
    return null;
  }
}

/**
 * The maxFee for a forwarded fast burn of `amount`: Circle's fast fee (rounded
 * up) plus its forwarding fee at the high estimate. Circle takes all of it, and
 * a maxFee short of both turns the transfer into a standard one (hours from
 * Starknet), so the high estimate is the honest price.
 */
export function outMaxFee(amount: bigint, fastBps: number, forward: ForwardFee): bigint {
  return circleFee(amount, fastBps) + forward.high;
}

/** The recipient as CCTP writes it: an EVM address padded to 32 bytes, or 32 bytes already (a Solana token account). */
export function recipientBytes32(recipient: string): string {
  return /^0x[0-9a-fA-F]{64}$/.test(recipient) ? recipient.toLowerCase() : evmToBytes32(recipient);
}

export type IrisOutbound = { status: "pending" } | { status: "complete"; forwardState: string | null; destinationMintTxHash: string | null; destinationDomain: number };

/**
 * Whether the money is there: Circle says its delivery is complete, or names the mint it has seen on the
 * destination. The mint comes first: `forwardState` read CONFIRMED for minutes after the USDC had landed
 * (Stellar to Base Sepolia, 23 Dec 2026), and Circle's documentation has no such state.
 */
export function outboundLanded(m: { forwardState?: string | null; destinationMintTxHash?: string | null }): boolean {
  return m.forwardState === "COMPLETE" || (Boolean(m.destinationMintTxHash) && m.forwardState !== "FAILED");
}

/** Circle's view of the burn in a transaction on `fromDomain` (GET /v2/messages/{fromDomain}?transactionHash=): pending, or signed and how its delivery stands. */
export function irisOutboundFrom(json: unknown, fromDomain: number): IrisOutbound | null {
  const list = (json as { messages?: unknown } | null)?.messages;
  if (!Array.isArray(list) || !list.length) return null;
  const m = list[0] as { status?: unknown; forwardState?: unknown; destinationMintTxHash?: unknown; decodedMessage?: { sourceDomain?: unknown; destinationDomain?: unknown } | null };
  const src = m.decodedMessage?.sourceDomain;
  if (src !== undefined && src !== null && Number(src) !== fromDomain) return null;
  if (m.status !== "complete") return { status: "pending" };
  const dst = Number(m.decodedMessage?.destinationDomain);
  // An EVM transaction hash, or a Solana signature (base58).
  const hash =
    typeof m.destinationMintTxHash === "string" && (/^0x[0-9a-fA-F]+$/.test(m.destinationMintTxHash) || /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(m.destinationMintTxHash))
      ? m.destinationMintTxHash
      : null;
  return { status: "complete", forwardState: typeof m.forwardState === "string" ? m.forwardState : null, destinationMintTxHash: hash, destinationDomain: Number.isSafeInteger(dst) ? dst : -1 };
}
