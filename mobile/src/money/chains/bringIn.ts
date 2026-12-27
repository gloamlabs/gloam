/**
 * Moving dollars from the Gloam wallet into a private balance on Starknet, as
 * gloam.trade does it (app/src/lib/starknetPrivacy/cctp, cctpRelay): the rules
 * and the record of one on its way. Plain TypeScript, no React Native and no
 * SDK. Checked by scripts/selftest-bring-in.mts.
 *
 * Two routes, one end:
 *  - Base and Ethereum: the wallet burns USDC for Circle to mint on the
 *    person's own Starknet account (depositForBurn, domain 25).
 *  - Robinhood Chain, Tempo, BNB Chain and Elysium: the wallet pays one Relay
 *    order there. Relay delivers USDC on Base and burns it to that account in
 *    the same transaction.
 * Then Gloam's relay hands Circle's signed message to Starknet and is paid from
 * what arrives, and the usual add makes it private (scripts/chains/cctpIn.ts).
 *
 * The burn names the Starknet account, so from the moment it is signed the
 * money can only reach that account, whoever delivers it.
 *
 * What is public: the wallet, the amount and the Starknet account it is for.
 * It is private once it is added.
 */
import { decodeFunctionData, encodeFunctionData, isAddress, parseAbi, type Address, type Hex } from 'viem';

import type { Move } from '../../data/mock';
import { STARKNET_MINTER } from './cashOutTo';
import { parseUnits, unitsText } from './rules';

/** Circle's number for Starknet. */
export const STARKNET_DOMAIN = 25;
/** Circle's TokenMessengerV2, at the same address on Base and Ethereum. */
export const TOKEN_MESSENGER: Address = '0x28b5a0e9C621a5BadaA536219b3a228C8168cf5d';
const ZERO32 = `0x${'0'.repeat(64)}` as Hex;
/** Circle's fast transfer. */
const FAST = 1000;

export const BURN_ABI = parseAbi([
  'function depositForBurn(uint256 amount, uint32 destinationDomain, bytes32 mintRecipient, address burnToken, bytes32 destinationCaller, uint256 maxFee, uint32 minFinalityThreshold)',
  'event DepositForBurn(address indexed burnToken, uint256 amount, address indexed depositor, bytes32 mintRecipient, uint32 destinationDomain, bytes32 destinationTokenMessenger, bytes32 destinationCaller, uint256 maxFee, uint32 indexed minFinalityThreshold, bytes hookData)',
]);
const ORDER_ABI = parseAbi(['function approve(address spender, uint256 amount) returns (bool)', 'function depositErc20(address depositor, address token, uint256 amount, bytes32 id)']);

export type BringToken = { /** What gloam.trade calls it. */ symbol: string; address: Address; decimals: number };
export type BringSource = {
  chainId: number;
  name: string;
  /** `burn`: straight from there. `order`: over the bridge to Base first. */
  route: 'burn' | 'order';
  /** Circle's number for the network the burn happens on. */
  domain: number;
  tokens: readonly BringToken[];
};

const BASE_DOMAIN = 6;
/** gloam.trade's list, less the networks the Gloam wallet doesn't live on. */
export const BRING_SOURCES: readonly BringSource[] = [
  { chainId: 8453, name: 'Base', route: 'burn', domain: BASE_DOMAIN, tokens: [{ symbol: 'USDC', address: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', decimals: 6 }] },
  { chainId: 1, name: 'Ethereum', route: 'burn', domain: 0, tokens: [{ symbol: 'USDC', address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', decimals: 6 }] },
  { chainId: 4663, name: 'Robinhood Chain', route: 'order', domain: BASE_DOMAIN, tokens: [{ symbol: 'USDG', address: '0x5fc5360d0400a0fd4f2af552add042d716f1d168', decimals: 6 }] },
  { chainId: 4217, name: 'Tempo', route: 'order', domain: BASE_DOMAIN, tokens: [{ symbol: 'USDC.e', address: '0x20c000000000000000000000b9537d11c60e8b50', decimals: 6 }] },
  {
    chainId: 56,
    name: 'BNB Chain',
    route: 'order',
    domain: BASE_DOMAIN,
    tokens: [
      { symbol: 'USDT', address: '0x55d398326f99059ff775485246999027b3197955', decimals: 18 },
      { symbol: 'USDC', address: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', decimals: 18 },
    ],
  },
  { chainId: 99901, name: 'Elysium', route: 'order', domain: BASE_DOMAIN, tokens: [{ symbol: 'USDC', address: '0xb47c4c8f73f009cc0c0d3f92b388d13e293f0b65', decimals: 6 }] },
];

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** The way in for a coin the wallet holds, or null when that coin has none. */
export function bringFrom(chainId: number, token: string): { source: BringSource; token: BringToken } | null {
  const source = BRING_SOURCES.find((s) => s.chainId === chainId);
  const t = source?.tokens.find((x) => same(x.address, token));
  return source && t ? { source, token: t } : null;
}

/** A Starknet account as bytes32. Never one that fits in 20 bytes: that is an EVM address, and money minted to it on Starknet is lost. */
export function starknetBytes32(address: string): Hex {
  const v = /^0x[0-9a-fA-F]{1,64}$/.test(address) ? BigInt(address) : 0n;
  if (v < 1n << 160n || v >= 1n << 251n) throw new Error('Not a Starknet account.');
  return `0x${v.toString(16).padStart(64, '0')}`;
}

/* ------------------------------------------------------------------ Circle's message */

/** A burn to Starknet as Circle's message says it (CCTP V2: a 148-byte header, then the burn), or null for anything else. */
export function readBurn(message: string): { from: number; account: string; amount: bigint; /** What lands: the amount less Circle's fee. */ minted: bigint } | null {
  if (!/^0x([0-9a-fA-F]{2})+$/.test(message) || message.length < 2 + 376 * 2) return null;
  const at = (start: number, bytes: number) => BigInt(`0x${message.slice(2 + start * 2, 2 + (start + bytes) * 2)}`);
  const body = 148;
  if (at(0, 4) !== 1n || at(body, 4) !== 1n || at(8, 4) !== BigInt(STARKNET_DOMAIN) || at(76, 32) !== BigInt(STARKNET_MINTER)) return null;
  const amount = at(body + 68, 32);
  const minted = amount - at(body + 164, 32);
  if (minted <= 0n) return null;
  return { from: Number(at(4, 4)), account: `0x${at(body + 36, 32).toString(16)}`, amount, minted };
}

/* ------------------------------------------------------------------ what it costs */

/** What Gloam's relay answers about it (GET /api/starknet/cctp): off, or its fee to bring money in and Circle's fee from each network, in basis points. */
export type BringInfo = { on: boolean; fee: bigint; bps: Record<number, number> };
const OFF: BringInfo = { on: false, fee: 0n, bps: {} };

/** Read strictly: a network it didn't price is left out, anything malformed is "off". */
export function bringInfoFrom(json: unknown): BringInfo {
  const j = json as { on?: unknown; network?: unknown; fee?: unknown; sources?: unknown } | null;
  if (!j || j.on !== true || j.network !== 'mainnet' || typeof j.fee !== 'string' || !/^\d{1,9}$/.test(j.fee) || !Array.isArray(j.sources)) return OFF;
  const bps: Record<number, number> = {};
  for (const s of j.sources as { domain?: unknown; fastBps?: unknown }[]) {
    if (typeof s?.domain === 'number' && typeof s.fastBps === 'number' && Number.isFinite(s.fastBps) && s.fastBps >= 0 && s.fastBps <= 100) bps[s.domain] = s.fastBps;
  }
  return { on: true, fee: BigInt(j.fee), bps };
}

/** Circle's fee on `amount`, rounded up. Its fees have decimals (1.3), so in hundredths of a basis point. */
export function circleFee(amount: bigint, bps: number): bigint {
  const c = BigInt(Math.round(bps * 100));
  return c === 0n ? 0n : (amount * c + 999_999n) / 1_000_000n;
}

/** The most the burn lets Circle take: its fee and a fifth, as Circle advises. It takes only its fee. */
export function burnMaxFee(amount: bigint, bps: number): bigint {
  const fee = circleFee(amount, bps);
  if (fee === 0n) return 0n;
  const room = (fee * 120n + 99n) / 100n;
  return room < amount ? room : amount - 1n;
}

export type BringCosts = { /** Circle's. */ transfer: bigint; /** Gloam's, to bring it in and to add it. */ gloam: bigint; /** What becomes private, at least. */ lands: bigint };

/** What moving `amount` USDC costs and leaves, or null when it leaves nothing. */
export function bringCosts(amount: bigint, bps: number, fee: bigint, addFee: bigint): BringCosts | null {
  const transfer = circleFee(amount, bps);
  const gloam = fee + addFee;
  const lands = amount - transfer - gloam;
  return lands > 0n ? { transfer, gloam, lands } : null;
}

/** A dollar at least, as on gloam.trade. */
export const BRING_MIN = 1_000_000n;
/** The most the order route takes at once (gloam.trade's own bound). */
export const BRING_MAX = 10_000_000_000n;

/** Why `amount` USDC can't be moved, in a few words, or null. `most`: the most one add takes. */
export function bringProblem(amount: bigint, costs: BringCosts | null, fee: bigint, most: bigint | null): string | null {
  if (amount < BRING_MIN) return '$1 at least';
  if (!costs) return 'Less than the fees';
  const cap = most === null || most + fee > BRING_MAX ? BRING_MAX : most + fee;
  return amount > cap ? `At most $${unitsText(cap, 6, true).replace(/\.00$/, '')} at once` : null;
}

/* ------------------------------------------------------------------ what the wallet signs */

export type BringCall = { kind: 'approve' | 'deposit'; to: Address; data: Hex; value: bigint; gas: bigint | null };

const approveCall = (token: Address, spender: Address, amount: bigint): BringCall => ({
  kind: 'approve',
  to: token,
  data: encodeFunctionData({ abi: ORDER_ABI, functionName: 'approve', args: [spender, amount] }),
  value: 0n,
  gas: null,
});

/** Base and Ethereum: let Circle take exactly this much (unless it may already), then burn it to the Starknet account. */
export function burnCalls(p: { source: BringSource; account: string; amount: bigint; bps: number; allowance: bigint }): BringCall[] {
  if (p.source.route !== 'burn') throw new Error('That network has no burn of its own.');
  if (p.amount <= 0n) throw new Error('Enter an amount.');
  const usdc = p.source.tokens[0]!.address;
  const burn: BringCall = {
    kind: 'deposit',
    to: TOKEN_MESSENGER,
    data: encodeFunctionData({
      abi: BURN_ABI,
      functionName: 'depositForBurn',
      // Destination caller 0: anyone may deliver it, and it can only go to the account.
      args: [p.amount, STARKNET_DOMAIN, starknetBytes32(p.account), usdc, ZERO32, burnMaxFee(p.amount, p.bps), FAST],
    }),
    value: 0n,
    gas: null,
  };
  return p.allowance >= p.amount ? [burn] : [approveCall(usdc, TOKEN_MESSENGER, p.amount), burn];
}

/** The bridge's order as the phone takes it: what leaves the wallet, and the calls that pay it. */
export type BringOrder = { id: Hex; pay: bigint; calls: BringCall[]; seconds: number };

const OFF_ORDER = "The bridge's answer didn't match what you asked for. Nothing was sent. Try again.";

/**
 * gloam.trade's answer to an order (POST /api/starknet/cctp/relay), taken only
 * when it does what was asked and no more: an approve of exactly what is paid,
 * to the contract that takes it, then that contract's deposit of exactly that
 * much of that coin, from this wallet, under this order's own number. Nothing
 * else is ever signed.
 */
export function readOrder(json: unknown, ask: { source: BringSource; token: BringToken; amount: bigint; wallet: string }): BringOrder {
  const j = json as { ok?: unknown; quote?: { requestId?: unknown; txs?: unknown; pay?: unknown; symbol?: unknown; amount?: unknown; seconds?: unknown } } | null;
  const q = j?.ok === true ? j.quote : null;
  if (!q || typeof q.requestId !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(q.requestId)) throw new Error(OFF_ORDER);
  if (q.symbol !== ask.token.symbol || q.amount !== ask.amount.toString() || typeof q.pay !== 'string') throw new Error(OFF_ORDER);
  const pay = parseUnits(q.pay, ask.token.decimals);
  // Dollars for dollars: never more than a tenth and two dollars over what arrives (gloam.trade's own bound).
  const inUsdc = pay === null ? 0n : ask.token.decimals >= 6 ? pay / 10n ** BigInt(ask.token.decimals - 6) : pay * 10n ** BigInt(6 - ask.token.decimals);
  if (pay === null || pay <= 0n || inUsdc > (ask.amount * 11n) / 10n + 2_000_000n) throw new Error(OFF_ORDER);
  const txs = Array.isArray(q.txs) ? (q.txs as { to?: unknown; data?: unknown; value?: unknown; chainId?: unknown }[]) : [];
  if (txs.length < 1 || txs.length > 2) throw new Error(OFF_ORDER);
  const calls = txs.map((t, i): BringCall => {
    if (typeof t?.to !== 'string' || !isAddress(t.to, { strict: false }) || typeof t.data !== 'string' || !/^0x[0-9a-fA-F]+$/.test(t.data) || t.value !== '0' || t.chainId !== ask.source.chainId) throw new Error(OFF_ORDER);
    return { kind: i === txs.length - 1 ? 'deposit' : 'approve', to: t.to as Address, data: t.data as Hex, value: 0n, gas: null };
  });
  try {
    const last = calls[calls.length - 1]!;
    const d = decodeFunctionData({ abi: ORDER_ABI, data: last.data });
    if (d.functionName !== 'depositErc20') throw new Error(OFF_ORDER);
    const [depositor, token, amount, id] = d.args;
    // Never the coin's own contract, and never the wallet itself.
    if (same(last.to, ask.token.address) || same(last.to, ask.wallet)) throw new Error(OFF_ORDER);
    if (!same(depositor, ask.wallet) || !same(token, ask.token.address) || amount !== pay || BigInt(id) === 0n) throw new Error(OFF_ORDER);
    if (calls.length === 2) {
      const a = decodeFunctionData({ abi: ORDER_ABI, data: calls[0]!.data });
      if (a.functionName !== 'approve' || !same(calls[0]!.to, ask.token.address) || !same(a.args[0], last.to) || a.args[1] !== pay) throw new Error(OFF_ORDER);
    }
  } catch {
    throw new Error(OFF_ORDER);
  }
  const seconds = typeof q.seconds === 'number' && q.seconds > 0 && q.seconds < 86_400 ? q.seconds : 30;
  return { id: q.requestId.toLowerCase() as Hex, pay, calls, seconds };
}

/**
 * What to ask the bridge for when all of a balance should go: the fee it named
 * for `asked` comes off, with a twentieth more for the price moving, down to a cent.
 */
export function orderThatFits(asked: bigint, payUsdc: bigint, haveUsdc: bigint): bigint {
  const over = payUsdc - haveUsdc;
  if (over <= 0n) return asked;
  const less = asked - (over * 105n) / 100n;
  return less > 0n ? (less / 10_000n) * 10_000n : 0n;
}

/* ------------------------------------------------------------------ one on its way */

/**
 * One on its way, written down before the wallet sends it and kept until it is
 * private, so a closed app picks it up again. Not a secret: the wallet, the
 * amount and the Starknet account are all on the public chain already.
 */
export type BringIn = {
  v: 1;
  /** The order's number, or one made up here. */
  id: string;
  /** The Gloam wallet that pays, so another account on this phone never sees it. */
  wallet: string;
  /** The Starknet account it is for: the app's name for it, and its address. */
  account: string;
  to: string;
  chainId: number;
  /** What left the wallet, as the review said it: "20.06" and "USDG". */
  paid: string;
  symbol: string;
  /** USDC burned to the account, base units. */
  amount: string;
  /** Gloam's fee to bring it in, and to add it, as the review said them. */
  fee: string;
  addFee: string;
  /** The wallet's number for the transaction, and the block before it: they find one whose answer got lost. */
  nonce: number;
  block: string | null;
  at: number;
  /**
   * sending: handed to the wallet, no answer yet. sent: on its way out.
   * burned: it left. landed: on the Starknet account, about to be made private.
   * adding: that is being done now.
   */
  stage: 'sending' | 'sent' | 'burned' | 'landed' | 'adding';
  /** Its transaction where it was paid. */
  sent?: string;
  /** The transaction Circle signs (on Base for an order). */
  burn?: string;
  /** What reached the account, base units, and whether the pool may already take it. */
  landed?: string;
  approved?: boolean;
  /** When the stage began. */
  since: number;
  /** It ended without reaching Starknet, or nobody can say: kept until the person has seen it. */
  end?: { state: 'back' | 'never' | 'unsure'; why: string };
};

const DIGITS = /^\d{1,30}$/;
const TX = /^0x[0-9a-fA-F]{64}$/;
const STAGES: readonly BringIn['stage'][] = ['sending', 'sent', 'burned', 'landed', 'adding'];

export function isBringIn(v: unknown): v is BringIn {
  const r = v as Partial<BringIn> | null;
  if (!r || r.v !== 1 || typeof r.id !== 'string' || !r.id || !BRING_SOURCES.some((s) => s.chainId === r.chainId)) return false;
  if (typeof r.wallet !== 'string' || !isAddress(r.wallet, { strict: false }) || typeof r.account !== 'string' || typeof r.to !== 'string' || typeof r.symbol !== 'string' || typeof r.paid !== 'string') return false;
  for (const n of [r.amount, r.fee, r.addFee]) if (typeof n !== 'string' || !DIGITS.test(n)) return false;
  if (typeof r.nonce !== 'number' || (r.block !== null && (typeof r.block !== 'string' || !DIGITS.test(r.block)))) return false;
  if (typeof r.at !== 'number' || typeof r.since !== 'number' || !STAGES.includes(r.stage as BringIn['stage'])) return false;
  for (const t of [r.sent, r.burn]) if (t !== undefined && (typeof t !== 'string' || !TX.test(t))) return false;
  if ((r.stage === 'burned' || r.stage === 'landed' || r.stage === 'adding') && !r.burn) return false;
  if (r.end !== undefined && (!['back', 'never', 'unsure'].includes(r.end?.state) || typeof r.end.why !== 'string')) return false;
  if ((r.stage === 'landed' || r.stage === 'adding') && (typeof r.landed !== 'string' || !DIGITS.test(r.landed))) return false;
  return true;
}

export const bringSource = (r: Pick<BringIn, 'chainId'>): BringSource => BRING_SOURCES.find((s) => s.chainId === r.chainId)!;
export const isOrder = (r: Pick<BringIn, 'chainId'>): boolean => bringSource(r).route === 'order';

/** Where each wallet's are kept. */
export const bringInKey = (wallet: string) => `gloam.bring-in.v1:${wallet.toLowerCase()}`;

export function parseBringIns(text: string | null, wallet: string): BringIn[] {
  try {
    const list = JSON.parse(text ?? '[]') as unknown;
    return Array.isArray(list) ? list.filter(isBringIn).filter((r) => same(r.wallet, wallet)) : [];
  } catch {
    return [];
  }
}

export const withBringIn = (list: readonly BringIn[], r: BringIn): BringIn[] => [r, ...list.filter((x) => x.id !== r.id)].sort((a, b) => b.at - a.at);

/** How far it is, for its page: leaving, crossing, being made private. */
export const bringStage = (r: Pick<BringIn, 'stage'>): number => (r.stage === 'sending' || r.stage === 'sent' ? 0 : r.stage === 'burned' ? 1 : 2);
export const bringStages = (from: string): string[] => [`Leaving ${from}`, 'Crossing to Starknet', 'Making it private'];

/** What became of one that never reached Starknet, in a few words. */
export const BRING_ENDS = { back: 'It came back', never: "It didn't go through", unsure: 'Not confirmed yet' } as const;

/** Its row in Activity while it is on its way. Once private, the account's own history has the row. */
export const BRING_ROW = 'bring-';
export function bringInMove(r: BringIn): Move {
  const from = bringSource(r).name;
  return {
    id: `${BRING_ROW}${r.id}`,
    kind: 'add',
    who: `From ${from}`,
    at: r.at,
    usd: Number(BigInt(r.amount)) / 1e6,
    coin: 'USDC',
    symbol: 'USDC',
    network: 'Starknet',
    state: 'arriving',
    eta: r.end ? BRING_ENDS[r.end.state] : bringStages(from)[bringStage(r)],
  };
}
