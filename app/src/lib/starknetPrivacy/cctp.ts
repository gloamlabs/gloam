/**
 * Bringing USDC into a Gloam private account on Starknet with Circle's CCTP
 * V2 (Starknet is CCTP domain 25). Shared by the browser and the server; pure,
 * checked by scripts/selftest-starknet-cctp.mts.
 *
 * The flow, and who pays what:
 *  1. On the source chain the person's own wallet burns USDC with
 *     depositForBurn(amount, 25, mintRecipient = their Gloam Starknet account,
 *     USDC, destinationCaller = 0, maxFee, minFinalityThreshold). It pays that
 *     chain's gas, and Circle's fast transfer fee (a few hundredths of a
 *     percent, read from Circle's API) comes out of the amount at the mint.
 *  2. Circle's attestation service (Iris) signs the message. Gloam reads it
 *     through /api/starknet/cctp/message.
 *  3. Gloam's relay sends ONE Starknet transaction that does two things:
 *     MessageTransmitterV2.receive_message(message, attestation), which mints
 *     the USDC to the account, then the account's own signed outside execution
 *     (SNIP-9, caller = the relay) of exactly [USDC.transfer(relay, fee),
 *     USDC.approve(pool, rest)]. So the receive pays for itself from the money
 *     it delivers: the relay never pays STRK to mint for an account that didn't
 *     sign its fee, and checkCctpReceive below is the whole shape it sends.
 *  4. The existing Add privately proves the deposit of `rest` (its approve is
 *     already done) and pays the relay's usual fee inside the proof.
 *
 * Circle has no forwarding service into Starknet (its fee API answers
 * "Destination domain not supported for forwarding" for domain 25, read
 * 2026-11-27), so Gloam's relay is the one that calls receive_message.
 *
 * destinationCaller is 0 (anyone may deliver the message), on purpose: the
 * mint recipient is inside Circle's signed message, so whoever delivers it can
 * only put the person's own money in the person's own account. Naming the relay
 * instead would strand a transfer if the relay's account ever changes or Gloam
 * is down; with 0, any CCTP relayer or the person themselves can finish it, and
 * the money then sits on the account, where the plain Add privately takes it.
 *
 * What is public: the burn on the source chain (the wallet, the amount, and the
 * Starknet account it is for), the mint on Starknet into that account, and the
 * add from that account. The same as funding the account from any wallet: the
 * private part starts after the add.
 */
import { hash, num, type Call } from "starknet";
import {
  CCTP_BODY_VERSION,
  CCTP_MESSAGE_VERSION,
  CCTP_SOURCES,
  ZERO_BYTES32,
  burnFinality,
  burnMaxFee,
  bytesToHex,
  circleFee,
  decodeBurnMessage,
  hexToBytes,
  irisMessageFrom as irisMessageTo,
  mintedAmount,
  sameBytes32,
  validAttestation,
  type CctpSource,
  type IrisMessage,
} from "../cctp";
import type { StarknetNetwork } from "./config";

// What isn't Starknet's own (the chains, the message, the fees, Circle's API) is in lib/cctp.
export * from "../cctp";

/** Circle's domain for Starknet. */
export const CCTP_STARKNET_DOMAIN = 25;

/** lib/cctp's irisMessageFrom, for a burn to Starknet unless told otherwise. */
export function irisMessageFrom(json: unknown, toDomain = CCTP_STARKNET_DOMAIN): IrisMessage | null {
  return irisMessageTo(json, toDomain);
}

export type StarknetCctp = {
  messageTransmitter: string;
  tokenMessengerMinter: string;
  /** Circle's native USDC on Starknet, the token the minter mints. */
  usdc: string;
  /** Circle's attestation service for this network. */
  iris: string;
  /**
   * The contracts' classes the relay sends to (null: not pinned). Circle can
   * upgrade both; until Gloam checks a new class, bringing money in pauses.
   */
  classHashes: { messageTransmitter: string; tokenMessengerMinter: string } | null;
};

/**
 * Circle's CCTP V2 contracts on Starknet (developers.circle.com, CCTP Starknet
 * contracts, read 2026-11-27). On mainnet, read on chain the same day: the
 * transmitter's local domain is 25, version 1, 2 enabled attesters and a
 * threshold of 2, not paused; the minter's transmitter is that one, it is a
 * minter of the USDC below, and get_local_token maps USDC on every source
 * listed in CCTP_SOURCES to it. Sepolia is Circle's testnet set, not pinned.
 */
export const STARKNET_CCTP: Record<Exclude<StarknetNetwork, "devnet">, StarknetCctp> = {
  mainnet: {
    messageTransmitter: "0x02ebb5777b6dd8b26ea11d68fdf1d2c85cd2099335328be845a28c77a8aef183",
    tokenMessengerMinter: "0x07d421b9ca8aa32df259965cda8acb93f7599f69209a41872ae84638b2a20f2a",
    usdc: "0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb",
    iris: "https://iris-api.circle.com",
    classHashes: {
      messageTransmitter: "0x01a82c735c08fb38dbc5b7b6e5f57973ad3a8fcf224a5f082fb9a7c8388f7ba1",
      tokenMessengerMinter: "0x03de0c68dad6bab78275624542e25ffab0d4a80f5bfdfc19765d177746cb3c35",
    },
  },
  sepolia: {
    messageTransmitter: "0x04db7926c64f1f32a840f3fa95cb551f3801a3600bae87af87807a54dce12fe8",
    tokenMessengerMinter: "0x04bdde1e09a4b09a2f95d893d94a967b7717eb85a3f6deca8c080ee01fbc3370",
    usdc: "0x0512feac6339ff7889822cb5aa2a86c848e9d392bb0e3e237c008674feed8343",
    iris: "https://iris-api-sandbox.circle.com",
    classHashes: null,
  },
};

/** CCTP on this Starknet network, or null (a local devnet has none unless a test passes one). */
export function starknetCctp(network: StarknetNetwork): StarknetCctp | null {
  return network === "devnet" ? null : STARKNET_CCTP[network];
}

// ------------------------------------------------------------------ bytes

/**
 * Whether `v` can be a Starknet account: a hash below 2^251, never one that fits in 20 bytes (that
 * is an EVM address, and USDC minted to it on Starknet could never be moved). What the bring-in
 * routes and starknetToBytes32 ask (17 December sweep: an EVM address passed as the mint recipient).
 */
export function isStarknetAccountValue(v: bigint): boolean {
  return v >= 1n << 160n && v < 1n << 251n;
}

/** A Starknet account as CCTP's bytes32 (below 2^251, so it always fits). An EVM-sized value throws. */
export function starknetToBytes32(address: string | bigint): string {
  const v = BigInt(address);
  if (!isStarknetAccountValue(v)) throw new Error("Not a Starknet address.");
  return "0x" + v.toString(16).padStart(64, "0");
}

const bytesValue = (b: Uint8Array): bigint => (b.length ? BigInt(bytesToHex(b)) : 0n);

/**
 * Bytes as a Cairo ByteArray in calldata: the count of full 31-byte words, each
 * word, then the last partial word and its length. Checked against a real
 * receive_message on Starknet mainnet (tx 0x67508a74...f56a, 2026-11-27).
 */
export function byteArrayCalldata(b: Uint8Array): string[] {
  const full = Math.floor(b.length / 31);
  const out = [num.toHex(full)];
  for (let i = 0; i < full; i++) out.push(num.toHex(bytesValue(b.subarray(i * 31, i * 31 + 31))));
  const rest = b.subarray(full * 31);
  out.push(num.toHex(bytesValue(rest)), num.toHex(rest.length));
  return out;
}

// ------------------------------------------------------------------ the message

/** The nonce as the transmitter's is_nonce_used takes it (a u256: low, high). */
export function nonceCalldata(nonce: string): [string, string] {
  const v = BigInt(nonce);
  return [num.toHex(v & ((1n << 128n) - 1n)), num.toHex(v >> 128n)];
}

/** The transmitter's receive_message(message, attestation), both as ByteArrays. */
export function receiveMessageCall(cctp: Pick<StarknetCctp, "messageTransmitter">, message: string, attestation: string): Call {
  return {
    contractAddress: cctp.messageTransmitter,
    entrypoint: "receive_message",
    calldata: [...byteArrayCalldata(hexToBytes(message)), ...byteArrayCalldata(hexToBytes(attestation))],
  };
}

// ------------------------------------------------------------------ the relay's receive

const FELT_MAX = (1n << 251n) + 17n * (1n << 192n);
const U128 = 1n << 128n;
export const TRANSFER_SELECTOR = hash.getSelectorFromName("transfer");
export const APPROVE_SELECTOR_CCTP = hash.getSelectorFromName("approve");
export const OUTSIDE_V2 = "execute_from_outside_v2";
/** An outside execution may run for at most this long after the relay gets it. */
export const CCTP_OUTSIDE_WINDOW_S = 3_600;
const MAX_SIGNATURE_FELTS = 4;

export type CctpReceiveContext = {
  cctp: Pick<StarknetCctp, "messageTransmitter" | "tokenMessengerMinter" | "usdc">;
  /** The relay's own account. */
  relay: string;
  pool: string;
  /** Unix seconds. */
  now: number;
  /** The least the receive must pay the relay, in USDC base units (0: none asked). */
  minFee: bigint;
  /** The most the approve may allow (the relay's cap on one add). */
  maxApprove: bigint;
  /** Source domains the relay takes (default: every one in CCTP_SOURCES). */
  sources?: readonly CctpSource[];
};

export type CctpReceiveDecision =
  | {
      ok: true;
      account: string;
      nonce: string;
      sourceDomain: number;
      /** What the mint puts in the account (amount less Circle's fee). */
      minted: bigint;
      fee: bigint;
      approve: bigint;
      expirationBlock: bigint;
    }
  | { ok: false; reason: string };

const no = (reason: string): CctpReceiveDecision => ({ ok: false, reason });

function felts(call: Call): bigint[] | null {
  if (!Array.isArray(call.calldata)) return null;
  const out: bigint[] = [];
  for (const x of call.calldata as unknown[]) {
    try {
      const v = BigInt(x as string);
      if (v < 0n || v >= FELT_MAX) return null;
      out.push(v);
    } catch {
      return null;
    }
  }
  return out;
}

/**
 * The one shape the relay sends to bring money in: Circle's signed message for
 * a USDC burn to Starknet from a listed source, minted to `outside`'s account,
 * and that account's outside execution of exactly [USDC.transfer(relay, fee),
 * USDC.approve(pool, rest)] with fee + rest at most what the mint delivers.
 * The route also checks the chain (the account is a Gloam account, the nonce is
 * unused, the message hasn't expired, the cost is under the cap) and that the
 * whole transaction runs before it sends (not pure, so not here).
 */
export function checkCctpReceive(input: { message: string; attestation: string; outside: Call }, ctx: CctpReceiveContext): CctpReceiveDecision {
  if (typeof input.message !== "string" || typeof input.attestation !== "string") return no("bad_message");
  const m = decodeBurnMessage(input.message);
  if (!m) return no("bad_message");
  if (m.version !== CCTP_MESSAGE_VERSION || m.body.version !== CCTP_BODY_VERSION) return no("message_version");
  if (m.destinationDomain !== CCTP_STARKNET_DOMAIN) return no("not_to_starknet");
  if (!sameBytes32(m.recipient, ctx.cctp.tokenMessengerMinter)) return no("not_a_burn");
  const source = (ctx.sources ?? CCTP_SOURCES).find((s) => s.domain === m.sourceDomain);
  if (!source) return no("source_not_listed");
  if (!sameBytes32(m.sender, source.messenger)) return no("not_circles_messenger");
  if (!sameBytes32(m.body.burnToken, source.usdc)) return no("not_usdc");
  if (BigInt(m.nonce) === 0n) return no("not_signed");
  if (!(BigInt(m.destinationCaller) === 0n || sameBytes32(m.destinationCaller, ctx.relay))) return no("other_caller");
  if (m.body.hookData !== "0x") return no("hook_data");
  if (!validAttestation(input.attestation)) return no("bad_attestation");
  const minted = mintedAmount(m);
  if (minted <= 0n) return no("nothing_minted");

  const call = input.outside;
  if (!call || typeof call.contractAddress !== "string" || call.entrypoint !== OUTSIDE_V2) return no("outside_shape");
  let account: bigint;
  try {
    account = BigInt(call.contractAddress);
  } catch {
    return no("outside_shape");
  }
  if (account !== BigInt(m.body.mintRecipient)) return no("not_the_recipient");
  const cd = felts(call);
  if (!cd) return no("outside_shape");
  // caller, nonce, execute_after, execute_before, calls_len, then
  // transfer: to, selector, 3, recipient, low, high; approve: to, selector, 3, spender, low, high;
  // then signature_len, ...signature.
  if (cd.length < 5 + 12 + 1) return no("outside_shape");
  const [caller, , after, before, nCalls] = cd;
  if (!sameBytes32(caller!, ctx.relay)) return no("outside_caller");
  if (nCalls !== 2n) return no("outside_two_calls");
  const now = BigInt(Math.floor(ctx.now));
  if (before! <= now) return no("outside_expired");
  if (before! - now > BigInt(CCTP_OUTSIDE_WINDOW_S) || after! >= before!) return no("outside_window");
  const usdc = BigInt(ctx.cctp.usdc);
  const [t1, s1, l1, to, feeLow, feeHigh] = cd.slice(5, 11);
  const [t2, s2, l2, spender, appLow, appHigh] = cd.slice(11, 17);
  if (t1 !== usdc || s1 !== BigInt(TRANSFER_SELECTOR) || l1 !== 3n) return no("fee_transfer_only");
  if (!sameBytes32(to!, ctx.relay)) return no("fee_to_relay");
  if (t2 !== usdc || s2 !== BigInt(APPROVE_SELECTOR_CCTP) || l2 !== 3n) return no("approve_only");
  if (!sameBytes32(spender!, ctx.pool)) return no("approve_spender");
  if (feeHigh !== 0n || feeLow! >= U128 || appHigh !== 0n || appLow! >= U128) return no("amount_shape");
  const sigLen = cd[17]!;
  if (sigLen === 0n || sigLen > BigInt(MAX_SIGNATURE_FELTS)) return no("outside_signature");
  if (cd.length !== 18 + Number(sigLen)) return no("outside_shape");
  const fee = feeLow!;
  const approve = appLow!;
  if (fee < ctx.minFee) return no("fee_too_low");
  if (approve <= 0n || approve > ctx.maxApprove) return no("approve_amount");
  if (fee + approve > minted) return no("more_than_minted");
  return {
    ok: true,
    account: num.toHex(account),
    nonce: m.nonce,
    sourceDomain: m.sourceDomain,
    minted,
    fee,
    approve,
    expirationBlock: m.body.expirationBlock,
  };
}

/** The two calls the account signs for the relay's receive: the fee, then the approve for the add. */
export function receiveOutsideCalls(input: { usdc: string; relay: string; pool: string; fee: bigint; approve: bigint }): Call[] {
  const u256 = (v: bigint) => [num.toHex(v % U128), num.toHex(v / U128)];
  return [
    { contractAddress: input.usdc, entrypoint: "transfer", calldata: [input.relay, ...u256(input.fee)] },
    { contractAddress: input.usdc, entrypoint: "approve", calldata: [input.pool, ...u256(input.approve)] },
  ];
}

// ------------------------------------------------------------------ the EVM burn

/** depositForBurn's arguments for a burn from `source` to the Starknet account `account`. */
export function depositForBurnArgs(input: { source: CctpSource; account: string; amount: bigint; bps: number }) {
  if (input.source.kind !== "evm") throw new Error("Not an EVM source.");
  if (input.amount <= 0n) throw new Error("Invalid amount.");
  return [
    input.amount,
    CCTP_STARKNET_DOMAIN,
    starknetToBytes32(input.account) as `0x${string}`,
    `0x${input.source.usdc.slice(-40)}` as `0x${string}`,
    ZERO_BYTES32 as `0x${string}`,
    burnMaxFee(input.amount, input.bps, input.source.fast),
    burnFinality(input.source),
  ] as const;
}

// ------------------------------------------------------------------ what a bring-in costs

export type BringInCosts = {
  /** Circle's fee at most (taken from the amount at the mint). */
  circle: bigint;
  /** Gloam's relay fee on the receive (from the minted USDC). */
  receive: bigint;
  /** Gloam's relay fee on the private add (inside its proof). */
  add: bigint;
  /** What lands in the private balance, at least. */
  lands: bigint;
};

/** What a bring-in of `amount` from `source` costs and leaves, in USDC base units. Null when it leaves nothing. */
export function bringInCosts(amount: bigint, source: Pick<CctpSource, "fast">, bps: number, receiveFee: bigint, addFee: bigint): BringInCosts | null {
  const circle = source.fast ? circleFee(amount, bps) : 0n;
  const lands = amount - circle - receiveFee - addFee;
  if (lands <= 0n) return null;
  return { circle, receive: receiveFee, add: addFee, lands };
}
