/**
 * USDC from another network to a public Stellar wallet: the burn the person's
 * wallet signs there, and the message Gloam's relay delivers (cctp.ts says the
 * whole flow).
 *
 * A burn to Stellar that names anything but Circle's forwarder, as both its
 * recipient and the only one who may deliver it, loses the money for good. So
 * bringInTerms is the one place those are written, and just before the wallet
 * is asked, checkEvmBurn and checkSolanaBurn read the exact bytes it will sign
 * and compare them with the forwarder's address decoded afresh from its text.
 * Checked by scripts/selftest-stellar-cctp.mts.
 */
import { StrKey } from "@stellar/stellar-sdk/base";
import { decodeFunctionData, encodeFunctionData, parseAbi, type Hex } from "viem";
import {
  CCTP_BODY_VERSION, CCTP_MESSAGE_VERSION, EVM_CCTP_ABI, burnFinality, burnMaxFee, bytesToHex, evmMessenger, hexToBytes, mintedAmount, sameBytes32,
  type CctpBurnMessage, type CctpSource,
} from "../cctp";
import { WalletError } from "../stellarWallet";
import { CCTP_STELLAR_DOMAIN, MIN_BRING_IN, UNIT, chainByDomain, type StellarCctp } from "./cctp";

const ABI = parseAbi(EVM_CCTP_ABI);

// ------------------------------------------------------------------ the hook

const HOOK_HEAD = 32;

/** What the forwarder reads in a message: 24 zero bytes, version 0, a length, then the Stellar address as text. */
export function stellarHook(recipient: string): Uint8Array {
  if (!StrKey.isValidEd25519PublicKey(recipient)) throw new WalletError("That isn’t a Stellar wallet’s address.");
  const text = new TextEncoder().encode(recipient);
  const out = new Uint8Array(HOOK_HEAD + text.length);
  out[HOOK_HEAD - 1] = text.length; // 56: the length is a big-endian uint32, the rest of the head is zero
  out.set(text, HOOK_HEAD);
  return out;
}

/** The wallet a hook names, or null when it isn't exactly what stellarHook writes. */
export function readStellarHook(hook: Uint8Array): string | null {
  const to = new TextDecoder().decode(hook.subarray(HOOK_HEAD));
  if (!StrKey.isValidEd25519PublicKey(to)) return null;
  const exact = stellarHook(to);
  return exact.length === hook.length && exact.every((b, i) => b === hook[i]) ? to : null;
}

// ------------------------------------------------------------------ the burn

export type BringIn = {
  cctp: StellarCctp;
  source: CctpSource;
  /** The public Stellar wallet it lands in. */
  to: string;
  /** Circle's units (6 decimals). */
  amount: bigint;
  /** Circle's fast fee from this source, in basis points. */
  bps: number;
};

export type BurnTerms = { amount: bigint; domain: number; mintRecipient: string; caller: string; maxFee: bigint; finality: number; hook: Uint8Array };

/** The burn, on any network. The forwarder is the recipient and the only one who may deliver. */
export function bringInTerms({ cctp, source, to, amount, bps }: BringIn): BurnTerms {
  if (!cctp.chains.includes(source)) throw new WalletError("Gloam doesn’t bring money in from there.");
  if (amount < MIN_BRING_IN) throw new WalletError("Bring in at least 1 USDC.");
  return {
    amount,
    domain: CCTP_STELLAR_DOMAIN,
    mintRecipient: cctp.forwarderBytes,
    caller: cctp.forwarderBytes,
    maxFee: burnMaxFee(amount, bps, source.fast),
    finality: burnFinality(source),
    hook: stellarHook(to),
  };
}

const LOST = "This transfer isn’t the one Gloam made, so it wasn’t sent to your wallet. Nothing moved.";
/** Circle takes at most 0.2% on a fast transfer into Stellar, margin included; anything over is refused. */
const feeInRange = (amount: bigint, fee: bigint) => fee >= 0n && fee * 500n <= amount;

/** Throws unless `t` burns exactly `b.amount` to the forwarder, for `b.to`, at a fee in range. */
function checkTerms(t: BurnTerms, b: BringIn): void {
  const forwarder = bytesToHex(Uint8Array.from(StrKey.decodeContract(b.cctp.forwarder)));
  const ok =
    t.amount === b.amount &&
    t.domain === CCTP_STELLAR_DOMAIN &&
    t.mintRecipient.toLowerCase() === forwarder &&
    t.caller.toLowerCase() === forwarder &&
    t.finality === burnFinality(b.source) &&
    feeInRange(t.amount, t.maxFee) &&
    readStellarHook(t.hook) === b.to;
  if (!ok) throw new WalletError(LOST);
}

export type EvmCall = { to: string; data: Hex; value: string; chainId: number };

/** The burn an EVM wallet signs. */
export function evmBurn(b: BringIn): EvmCall {
  const t = bringInTerms(b);
  const call: EvmCall = {
    to: evmMessenger(b.source),
    data: encodeFunctionData({
      abi: ABI,
      functionName: "depositForBurnWithHook",
      args: [t.amount, t.domain, t.mintRecipient as Hex, `0x${b.source.usdc.slice(-40)}`, t.caller as Hex, t.maxFee, t.finality, bytesToHex(t.hook) as Hex],
    }),
    value: "0",
    chainId: b.source.chainId,
  };
  checkEvmBurn(call, b);
  return call;
}

/** Reads the call a wallet is about to be asked for and throws unless it is exactly this bring-in. */
export function checkEvmBurn(call: EvmCall, b: BringIn): void {
  const { functionName, args } = decodeFunctionData({ abi: ABI, data: call.data });
  if (functionName !== "depositForBurnWithHook" || call.to.toLowerCase() !== evmMessenger(b.source).toLowerCase() || BigInt(call.value) !== 0n || call.chainId !== b.source.chainId) throw new WalletError(LOST);
  const [amount, domain, mintRecipient, token, caller, maxFee, finality, hook] = args;
  if (!sameBytes32(token, b.source.usdc)) throw new WalletError(LOST);
  // Decoding forgives trailing or odd bytes; encoding what was read again doesn't.
  if (encodeFunctionData({ abi: ABI, functionName, args }) !== call.data.toLowerCase()) throw new WalletError(LOST);
  checkTerms({ amount, domain, mintRecipient, caller, maxFee, finality, hook: hexToBytes(hook) }, b);
}

// ------------------------------------------------------------------ the burn from Solana

const SOLANA_MESSENGER = "CCTPV2vPZJS2u2BBsUoscuikbYjnpFmbFsvVuJdgUMQe";
const SOLANA_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"; // ggignore
const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";
/** sha256("global:deposit_for_burn_with_hook"), its first 8 bytes. */
const WITH_HOOK = [111, 245, 62, 131, 204, 108, 223, 155];
/** Where deposit_for_burn_with_hook takes the owner and the mint among its accounts. */
const OWNER_AT = 0, MINT_AT = 10;

/** The terms in a Solana burn's instruction data, or null when it isn't one, to the last byte. */
export function readSolanaBurn(data: Uint8Array): BurnTerms | null {
  const FIXED = 8 + 8 + 4 + 32 + 32 + 8 + 4 + 4;
  if (data.length < FIXED || WITH_HOOK.some((b, i) => data[i] !== b)) return null;
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const hook = data.slice(FIXED);
  if (v.getUint32(FIXED - 4, true) !== hook.length) return null;
  return {
    amount: v.getBigUint64(8, true),
    domain: v.getUint32(16, true),
    mintRecipient: bytesToHex(data.slice(20, 52)),
    caller: bytesToHex(data.slice(52, 84)),
    maxFee: v.getBigUint64(84, true),
    finality: v.getUint32(92, true),
    hook,
  };
}

/**
 * Reads the Solana transaction Gloam built, just before the wallet is asked, and
 * throws unless it is this burn from `owner` and nothing else (compute limits aside).
 */
export async function checkSolanaBurn(tx: Uint8Array, owner: string, b: BringIn): Promise<void> {
  const { getCompiledTransactionMessageDecoder, getTransactionDecoder } = await import("@solana/kit");
  const m = getCompiledTransactionMessageDecoder().decode(getTransactionDecoder().decode(tx).messageBytes);
  if (m.version !== 0 && m.version !== "legacy") throw new WalletError(LOST);
  // An account from a lookup table can't be read here, so a transaction that uses one is refused.
  if ("addressTableLookups" in m && m.addressTableLookups?.length) throw new WalletError(LOST);
  const at = (i: number | undefined): string => (i === undefined ? "" : String(m.staticAccounts[i] ?? ""));
  if (at(0) !== owner) throw new WalletError(LOST);
  const calls = m.instructions.filter((ix) => at(ix.programAddressIndex) !== COMPUTE_BUDGET);
  const [burn] = calls;
  if (calls.length !== 1 || !burn || at(burn.programAddressIndex) !== SOLANA_MESSENGER) throw new WalletError(LOST);
  if (at(burn.accountIndices?.[OWNER_AT]) !== owner || at(burn.accountIndices?.[MINT_AT]) !== SOLANA_USDC) throw new WalletError(LOST);
  const terms = readSolanaBurn(Uint8Array.from(burn.data ?? []));
  if (!terms) throw new WalletError(LOST);
  checkTerms(terms, b);
}

// ------------------------------------------------------------------ the message

export type ReceiveCheck =
  | { ok: true; source: CctpSource; to: string; /** What lands, in Stellar's units. */ amount: bigint; expiration: bigint }
  | { ok: false; reason: string };

/** Whether a message Circle signed is a bring-in Gloam's relay pays to deliver: its own burn, from a listed network, and nothing else. */
export function checkReceive(m: CctpBurnMessage, cctp: StellarCctp): ReceiveCheck {
  const no = (reason: string): ReceiveCheck => ({ ok: false, reason });
  if (m.version !== CCTP_MESSAGE_VERSION || m.body.version !== CCTP_BODY_VERSION) return no("version");
  if (m.destinationDomain !== CCTP_STELLAR_DOMAIN || !sameBytes32(m.recipient, cctp.messengerBytes)) return no("not to Stellar");
  const source = chainByDomain(cctp, m.sourceDomain);
  if (!source || !sameBytes32(m.sender, source.messenger) || !sameBytes32(m.body.burnToken, source.usdc)) return no("source");
  if (!sameBytes32(m.body.mintRecipient, cctp.forwarderBytes) || !sameBytes32(m.destinationCaller, cctp.forwarderBytes)) return no("forwarder");
  const to = readStellarHook(hexToBytes(m.body.hookData));
  if (!to) return no("recipient");
  if (m.body.amount < MIN_BRING_IN) return no("amount");
  return { ok: true, source, to, amount: mintedAmount(m) * UNIT, expiration: m.body.expirationBlock };
}
