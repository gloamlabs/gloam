/**
 * Cashing out a Starknet private balance to an address on another network, as
 * gloam.trade does it (app/src/lib/starknetPrivacy/cctpOut): the rules shared by
 * the app (what the review shows) and the chains engine (scripts/chains/cctpOut.ts,
 * what is signed), so the two can't disagree. Plain TypeScript, no React Native
 * and no SDK. Checked by scripts/selftest-starknet-out.mts.
 *
 * One Starknet transaction does all of it: the private balance pays a one-time
 * account, and that account burns the USDC for Circle to mint on the other
 * network and pays Gloam's relay. If any part fails, all of it does. Circle
 * then delivers it and pays the gas there, so nothing is needed on that
 * network. Circle's fee comes out of the amount; Gloam's two fees (its usual
 * one, inside the proof, and one for the burn) come out of the private balance.
 *
 * What is public: the amount and the address it goes to, never which private
 * account it came from. The one-time account is a new one each time.
 */
import { isAddress } from 'viem';

/** Circle's CCTP V2 contracts on Starknet mainnet (gloam.trade's STARKNET_CCTP). */
export const STARKNET_MINTER = '0x07d421b9ca8aa32df259965cda8acb93f7599f69209a41872ae84638b2a20f2a';
export const STARKNET_USDC = '0x033068f6539f8e6e6b131e6b2b814e6c34a5224bc66947c47dab9dfee93b35fb';

/** Circle's TokenMessengerV2 and MessageTransmitterV2, at the same address on every chain below. */
const CIRCLE_CONTRACTS: readonly string[] = ['0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d', '0x81D40F21F12A8F0E3252Bccb954D722d4c464B64'];

export type OutChain = {
  chainId: number;
  name: string;
  /** Circle's number for the network. */
  domain: number;
  /** Circle's USDC there. */
  usdc: string;
};

/**
 * Where it can go: the EVM networks gloam.trade offers (CCTP_DESTINATIONS), less
 * the two the app has no logo for. Offered only while Gloam's relay prices them.
 */
export const OUT_CHAINS: readonly OutChain[] = [
  { chainId: 8453, name: 'Base', domain: 6, usdc: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913' },
  { chainId: 1, name: 'Ethereum', domain: 0, usdc: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
  { chainId: 42161, name: 'Arbitrum', domain: 3, usdc: '0xaf88d065e77c8cc2239327c5edb3a432268e5831' },
  { chainId: 10, name: 'Optimism', domain: 2, usdc: '0x0b2c639c533813f4aa9d7837caf62653d097ff85' },
  { chainId: 137, name: 'Polygon', domain: 7, usdc: '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359' },
  { chainId: 43114, name: 'Avalanche', domain: 1, usdc: '0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e' },
  { chainId: 130, name: 'Unichain', domain: 10, usdc: '0x078d782b760474a361dda0af3839290b0ef57ad6' },
  { chainId: 480, name: 'World Chain', domain: 14, usdc: '0x79a02482a880bce3f13e09da970dc34db4cd24d1' },
  { chainId: 59144, name: 'Linea', domain: 11, usdc: '0x176211869ca2b568f2a7d4ee941e073a821ee1ff' },
  { chainId: 143, name: 'Monad', domain: 15, usdc: '0x754704bc059f8c67012fed69bc8a327a5aafb603' },
  { chainId: 999, name: 'HyperEVM', domain: 19, usdc: '0xb88339cb7199b77e23db6e890353e22632ba630f' },
];

export function outChain(chainId: number | null | undefined): OutChain | null {
  return OUT_CHAINS.find((c) => c.chainId === chainId) ?? null;
}

/** An address as an EVM one looks: 0x and 40 hex digits. */
export const looksEvm = (v: string) => /^0x[0-9a-fA-F]{40}$/.test(v.trim());

/**
 * Why `v` can't be paid on `chain`, or null when it can: not an EVM address (or
 * one whose capitals don't check out, a mistyped one), nothing, or the USDC
 * there and Circle's own contracts, which no one can move money out of. Gloam's
 * own contracts are checked by the app (spend.ts gloamContractProblem), and all
 * of it again by Gloam's relay.
 */
export function outAddressProblem(chain: Pick<OutChain, 'name' | 'usdc'>, v: string): string | null {
  const t = v.trim();
  if (!t) return 'Enter an address';
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(t)) return `That's a Solana address, not one on ${chain.name}`;
  if (/^0x[0-9a-fA-F]{50,64}$/.test(t)) return `That's a Starknet address, not one on ${chain.name}`;
  if (!looksEvm(t)) return `Not an address on ${chain.name}`;
  if (!isAddress(t)) return "That address doesn't check out. Copy it again";
  if (BigInt(t) === 0n) return `Not an address on ${chain.name}`;
  if ([chain.usdc, ...CIRCLE_CONTRACTS].some((c) => c.toLowerCase() === t.toLowerCase())) return "That's a contract, not a wallet. Money sent there could never be moved";
  return null;
}

/* ------------------------------------------------------------------ what it costs */

/** Circle's price to one network: its fast transfer in basis points, and its delivery in base units (its high estimate). */
export type OutPrice = { fastBps: number; deliver: bigint };
/** What Gloam's relay answers about it (GET /api/starknet/cctp): off, or who sends it, Gloam's fee on the burn and each network's price. */
export type OutInfo = { on: boolean; relayer: string | null; burnFee: bigint; prices: Record<number, OutPrice> };

const NOT_ON: OutInfo = { on: false, relayer: null, burnFee: 0n, prices: {} };
const DIGITS = /^\d{1,12}$/;

/** The relay's answer, read strictly: a network it didn't price fully is left out, and anything malformed is "off". */
export function outInfoFrom(json: unknown): OutInfo {
  const j = json as { on?: unknown; network?: unknown; relayer?: unknown; fee?: unknown; destinations?: unknown } | null;
  if (!j || j.on !== true || j.network !== 'mainnet') return NOT_ON;
  if (typeof j.relayer !== 'string' || !/^0x[0-9a-fA-F]{1,64}$/.test(j.relayer) || typeof j.fee !== 'string' || !DIGITS.test(j.fee) || !Array.isArray(j.destinations)) return NOT_ON;
  const prices: Record<number, OutPrice> = {};
  for (const c of OUT_CHAINS) {
    const d = (j.destinations as { domain?: unknown; chainId?: unknown; fastBps?: unknown; forward?: { high?: unknown } | null }[]).find((x) => x?.domain === c.domain && x.chainId === c.chainId);
    const high = d?.forward?.high;
    const bps = d?.fastBps;
    if (typeof bps !== 'number' || !Number.isFinite(bps) || bps < 0 || bps > 100 || typeof high !== 'string' || !DIGITS.test(high)) continue;
    // More than 100 USDC to deliver is no price (gloam.trade's own bound).
    if (BigInt(high) >= 100_000_000n) continue;
    prices[c.chainId] = { fastBps: bps, deliver: BigInt(high) };
  }
  return { on: true, relayer: j.relayer, burnFee: BigInt(j.fee), prices };
}

export type OutCosts = {
  /** Circle's fee, its fast transfer and its delivery: it takes all of the burn's maxFee. */
  circle: bigint;
  /** Gloam's fees: on the cash out, inside the proof, and on the burn. */
  gloam: bigint;
  /** What leaves the private balance. */
  spent: bigint;
  /** What arrives. */
  arrives: bigint;
};

/** A cash out of `amount` at `price`: what it costs and what arrives. Null when nothing would. */
export function outCosts(amount: bigint, price: OutPrice, relayFee: bigint, burnFee: bigint): OutCosts | null {
  if (amount <= 0n) return null;
  // Basis points with decimals (1.3), as hundredths of one; rounded up, so it is never short.
  const fast = (amount * BigInt(Math.round(price.fastBps * 100)) + 999_999n) / 1_000_000n;
  const circle = fast + price.deliver;
  if (circle >= amount) return null;
  return { circle, gloam: relayFee + burnFee, spent: amount + relayFee + burnFee, arrives: amount - circle };
}

/**
 * How much less than the review said may arrive before it is shown again:
 * Circle's delivery price moves a little all the time. A cent, or a tenth of
 * its fee when that is more.
 */
export const outSlack = (circle: bigint): bigint => (circle / 10n > 10_000n ? circle / 10n : 10_000n);

/**
 * The fees in whole cents, as the difference between what leaves and what
 * arrives as those two are shown, so the three numbers on the review add up.
 */
export function shownFees(c: Pick<OutCosts, 'spent' | 'arrives'>, decimals: number): bigint {
  const cent = 10n ** BigInt(decimals - 2);
  return (c.spent / cent - c.arrives / cent) * cent;
}

/* ------------------------------------------------------------------ what the one-time account signs */

export type OutCall = { contractAddress: string; entrypoint: string; calldata: string[] };

const hex = (v: bigint) => `0x${v.toString(16)}`;
const u256 = (v: bigint) => [hex(v & ((1n << 128n) - 1n)), hex(v >> 128n)];

/** Circle's fast transfer threshold. */
const FAST = 1000n;
/** Circle's Forwarding Service hook ("cctp-forward", version 0, no data) as a Cairo ByteArray: 32 bytes, one full 31-byte word and one byte left. */
const FORWARD_HOOK = ['0x1', '0x636374702d666f727761726400000000000000000000000000000000000000', '0x0', '0x1'];

/**
 * The three calls the one-time account signs: let Circle's minter take
 * `amount`, burn it for `to` on `chain` with Circle's delivery, and pay the
 * relay `burnFee`. gloam.trade's oneTimeCalls, felt for felt.
 */
export function outCalls(i: { amount: bigint; chain: Pick<OutChain, 'domain'>; to: string; circle: bigint; relayer: string; burnFee: bigint }): OutCall[] {
  return [
    { contractAddress: STARKNET_USDC, entrypoint: 'approve', calldata: [STARKNET_MINTER, ...u256(i.amount)] },
    {
      contractAddress: STARKNET_MINTER,
      entrypoint: 'deposit_for_burn_with_hook',
      calldata: [...u256(i.amount), hex(BigInt(i.chain.domain)), ...u256(BigInt(i.to)), STARKNET_USDC, '0x0', '0x0', ...u256(i.circle), hex(FAST), ...FORWARD_HOOK],
    },
    { contractAddress: STARKNET_USDC, entrypoint: 'transfer', calldata: [i.relayer, ...u256(i.burnFee)] },
  ];
}

/* ------------------------------------------------------------------ whether it arrived */

/** `tx`: the transaction it landed with on the other network, once Circle names it. */
export type OutDelivery = { state: 'waiting' | 'arrived'; tx?: string };

/** Gloam's answer about a cash out's delivery (GET /api/starknet/cctp/message?domain=25): arrived once Circle says its mint is complete, or names the
 * mint it has seen there (it can go on saying CONFIRMED for minutes after the money landed: web lib/cctp outboundLanded). */
export function outDeliveryFrom(json: unknown): OutDelivery {
  const j = json as { ok?: unknown; status?: unknown; forwardState?: unknown; destinationMintTxHash?: unknown } | null;
  if (j?.ok !== true || j.status !== 'complete') return { state: 'waiting' };
  const tx = typeof j.destinationMintTxHash === 'string' && /^0x[0-9a-fA-F]{64}$/.test(j.destinationMintTxHash) ? j.destinationMintTxHash : undefined;
  if (j.forwardState !== 'COMPLETE' && !(tx && j.forwardState !== 'FAILED')) return { state: 'waiting' };
  return { state: 'arrived', ...(tx ? { tx } : {}) };
}
