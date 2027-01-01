/**
 * Bringing money over from another chain with a deposit address, the way
 * gloam.trade does it (web components/app/BridgeIn, app/api/bridge/quote and
 * app/api/bridge/status).
 *
 * gloam.trade asks Relay for a one-time deposit address on the chain the money
 * is on. Whatever is sent there arrives as the network's stablecoin in the Gloam
 * wallet, and from there it is added privately (flows/OwnWalletAdd). It takes two
 * steps because a deposit address can be paid from an exchange, and an exchange
 * can't sign the private deposit itself.
 *
 * Nothing here holds money or a key. The address is Relay's, bound to one order:
 * the coin and chain it comes from, the Gloam wallet it lands in, and a refund
 * address on the chain it comes from (the Gloam wallet itself on an EVM chain).
 */
import { commas } from '@/data/amounts';
import { isAddress } from 'viem';

import { STABLES_ONLY } from '@/data/flags';

import { SOLANA_ID } from './chains/assets';
import { GLOAM_ORIGIN } from './config';
import { timedFetch, type TimedReply } from './timedFetch';

export type BridgeKind = 'evm' | 'svm' | 'tvm' | 'bvm';
export type BridgeCoin = { symbol: string; decimals: number; stable: boolean };
export type BridgeSource = { id: number; name: string; kind: BridgeKind; logo: number; coins: BridgeCoin[] };

const usd = (symbol: string, decimals = 6): BridgeCoin => ({ symbol, decimals, stable: true });
const coin = (symbol: string, decimals: number): BridgeCoin => ({ symbol, decimals, stable: false });

export { SOLANA_ID };

/**
 * Chains money can come over from with a deposit address (web BRIDGE_CHAINS).
 * Stablecoins first. The ones Gloam lives on are here too, for money that should
 * land on another of them; money that stays needs no bridge (onGloam). Elysium
 * isn't one the bridge takes money from. The web's chains that only send ETH
 * (zkSync Era, Scroll, Ink, Blast) wait until a coin other than a dollar can come in.
 */
const ALL_SOURCES: readonly BridgeSource[] = [
  { id: 8453, name: 'Base', kind: 'evm', logo: require('../../assets/chains/base.png'), coins: [usd('USDC'), usd('USDT'), coin('ETH', 18)] },
  { id: 1, name: 'Ethereum', kind: 'evm', logo: require('../../assets/chains/ethereum.png'), coins: [usd('USDC'), usd('USDT'), usd('USDG'), usd('PYUSD'), coin('ETH', 18)] },
  { id: 56, name: 'BNB Chain', kind: 'evm', logo: require('../../assets/chains/bnb.png'), coins: [usd('USDT', 18), usd('USDC', 18), coin('BNB', 18)] },
  { id: 4663, name: 'Robinhood Chain', kind: 'evm', logo: require('../../assets/chains/robinhood.png'), coins: [usd('USDG'), coin('ETH', 18)] },
  { id: 4217, name: 'Tempo', kind: 'evm', logo: require('../../assets/chains/tempo.png'), coins: [usd('USDC.e')] },
  { id: SOLANA_ID, name: 'Solana', kind: 'svm', logo: require('../../assets/chains/solana.png'), coins: [usd('USDC'), usd('USDT'), usd('USDG'), usd('PYUSD'), coin('SOL', 9)] },
  { id: 42161, name: 'Arbitrum', kind: 'evm', logo: require('../../assets/chains/arbitrum.png'), coins: [usd('USDC'), usd('USDT'), coin('ETH', 18)] },
  { id: 10, name: 'Optimism', kind: 'evm', logo: require('../../assets/chains/optimism.png'), coins: [usd('USDC'), usd('USDT'), coin('ETH', 18)] },
  { id: 137, name: 'Polygon', kind: 'evm', logo: require('../../assets/chains/polygon.png'), coins: [usd('USDC'), usd('USDT')] },
  { id: 43114, name: 'Avalanche', kind: 'evm', logo: require('../../assets/chains/avalanche.png'), coins: [usd('USDC')] },
  { id: 8253038, name: 'Bitcoin', kind: 'bvm', logo: require('../../assets/chains/bitcoin.png'), coins: [coin('BTC', 8)] },
  { id: 728126428, name: 'Tron', kind: 'tvm', logo: require('../../assets/chains/tron.png'), coins: [usd('USDT'), coin('TRX', 6)] },
  { id: 130, name: 'Unichain', kind: 'evm', logo: require('../../assets/chains/unichain.png'), coins: [usd('USDC'), coin('ETH', 18)] },
  { id: 59144, name: 'Linea', kind: 'evm', logo: require('../../assets/chains/linea.png'), coins: [usd('USDC'), coin('ETH', 18)] },
  { id: 480, name: 'World Chain', kind: 'evm', logo: require('../../assets/chains/world.png'), coins: [usd('USDC'), coin('ETH', 18)] },
  { id: 999, name: 'HyperEVM', kind: 'evm', logo: require('../../assets/chains/hyperliquid.png'), coins: [usd('USDC'), coin('HYPE', 18)] },
  { id: 143, name: 'Monad', kind: 'evm', logo: require('../../assets/chains/monad.png'), coins: [usd('USDC'), usd('USDT0'), coin('MON', 18)] },
  { id: 146, name: 'Sonic', kind: 'evm', logo: require('../../assets/chains/sonic.png'), coins: [usd('USDC')] },
  { id: 5000, name: 'Mantle', kind: 'evm', logo: require('../../assets/chains/mantle.png'), coins: [usd('USDC'), usd('USDT0')] },
  { id: 196, name: 'X Layer', kind: 'evm', logo: require('../../assets/chains/xlayer.png'), coins: [usd('USDC'), usd('USDG')] },
  { id: 42220, name: 'Celo', kind: 'evm', logo: require('../../assets/chains/celo.png'), coins: [usd('USDC')] },
  { id: 100, name: 'Gnosis', kind: 'evm', logo: require('../../assets/chains/gnosis.png'), coins: [usd('USDC')] },
  { id: 80094, name: 'Berachain', kind: 'evm', logo: require('../../assets/chains/berachain.png'), coins: [usd('USDC')] },
];

/** What the app offers: stablecoins only unless the build says otherwise (data/flags STABLES_ONLY). */
export const BRIDGE_SOURCES: readonly BridgeSource[] = STABLES_ONLY
  ? ALL_SOURCES.map((s) => ({ ...s, coins: s.coins.filter((c) => c.stable) })).filter((s) => s.coins.length > 0)
  : ALL_SOURCES;

/** SOL on Solana, for selling what is held privately there (./farBuy). Not one of the coins Add money offers. */
const SOLANA = ALL_SOURCES.find((s) => s.id === SOLANA_ID)!;
export const SOL_SOURCE: { from: BridgeSource; coin: BridgeCoin } = { from: SOLANA, coin: SOLANA.coins.find((c) => c.symbol === 'SOL')! };

export function bridgeSource(name: string): BridgeSource | null {
  return BRIDGE_SOURCES.find((s) => s.name === name) ?? null;
}

/**
 * Where it lands: a Gloam network, with gloam.trade's key for it and the
 * stablecoin its vault takes there (web BRIDGE_DESTINATIONS). The server refuses
 * a network it has switched off, and the screen says so.
 */
export type BridgeLand = { chainId: number; name: string; key: string; symbol: string; token: string };
export const BRIDGE_LANDS: readonly BridgeLand[] = [
  { chainId: 8453, name: 'Base', key: 'base-mainnet', symbol: 'USDC', token: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' },
  { chainId: 4663, name: 'Robinhood Chain', key: 'robinhood-mainnet', symbol: 'USDG', token: '0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168' },
  { chainId: 1, name: 'Ethereum', key: 'ethereum-mainnet', symbol: 'USDC', token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48' },
  { chainId: 4217, name: 'Tempo', key: 'tempo-mainnet', symbol: 'USDC', token: '0x20c000000000000000000000b9537d11c60e8b50' },
  { chainId: 56, name: 'BNB Chain', key: 'bnb-mainnet', symbol: 'USDT', token: '0x55d398326f99059fF775485246999027B3197955' },
  { chainId: 99901, name: 'Elysium', key: 'elysium-mainnet', symbol: 'USDC', token: '0xb47c4C8F73F009CC0C0d3f92B388d13E293F0B65' },
];

/** SOL in a private account on Solana, bought by moving cash there (./farBuy). The account is Solana's own kind, so it isn't one of the vault networks above. */
export const SOL_LANDS: BridgeLand = { chainId: SOLANA_ID, name: 'Solana', key: 'solana', symbol: 'SOL', token: 'sol' };

/** Whether a source is a network Gloam lives on, where money sent to the Gloam wallet needs no bridge. */
export const onGloam = (s: Pick<BridgeSource, 'id'>): boolean => BRIDGE_LANDS.some((l) => l.chainId === s.id);

/** Where money from `from` can land: every Gloam network but the one it is already on. */
export const landsFrom = (from: Pick<BridgeSource, 'id'>): readonly BridgeLand[] => BRIDGE_LANDS.filter((l) => l.chainId !== from.id);

/** The network Home is on when money can land there, else the first it can. */
export function landFor(network: string, from?: Pick<BridgeSource, 'id'>): BridgeLand {
  const lands = from ? landsFrom(from) : BRIDGE_LANDS;
  return lands.find((l) => l.name === network) ?? lands[0];
}

/** The dollar bounds on one transfer (web BRIDGE_MIN_USD, BRIDGE_MAX_USD). */
export const BRIDGE_MIN_USD = 1;
export const BRIDGE_MAX_USD = 25_000;

const REFUND: Record<Exclude<BridgeKind, 'evm'>, RegExp> = {
  svm: /^[1-9A-HJ-NP-Za-km-z]{32,44}$/,
  tvm: /^T[1-9A-HJ-NP-Za-km-z]{33}$/,
  bvm: /^(bc1[02-9ac-hj-np-z]{11,71}|[13][1-9A-HJ-NP-Za-km-z]{25,34})$/,
};

/** An address on the source chain, roughly checked (web validRefundAddress). */
export function validSourceAddress(kind: BridgeKind, v: string): boolean {
  // Shape only, not the checksum: an address in any case is the same address.
  return kind === 'evm' ? isAddress(v, { strict: false }) : REFUND[kind].test(v);
}

/** What the refund address is called on a chain that isn't EVM. */
export const ADDRESS_NAME: Record<Exclude<BridgeKind, 'evm'>, string> = { svm: 'Solana', tvm: 'Tron', bvm: 'Bitcoin' };

/** A typed amount the server will take: digits, a dot, no more decimals than the coin has, and inside the dollar bounds for a stablecoin. */
export function amountProblem(c: BridgeCoin, typed: string): string | null {
  const t = typed.trim();
  if (!/^\d+(\.\d+)?$/.test(t) || !(Number(t) > 0)) return 'Enter an amount.';
  if ((t.split('.')[1] ?? '').length > c.decimals) return 'That amount has too many decimals.';
  if (c.stable && (Number(t) < BRIDGE_MIN_USD || Number(t) > BRIDGE_MAX_USD)) {
    return `Bring over $${BRIDGE_MIN_USD} to $${BRIDGE_MAX_USD.toLocaleString('en-US')} at a time.`;
  }
  return null;
}

/** A deposit address order, as gloam.trade returns it (web BridgeQuote). */
export type BridgeQuote = {
  requestId: string;
  depositAddress: string;
  tx: unknown;
  send: { amount: string; symbol: string; chain: string; chainId: number; usd: number | null };
  receive: { amount: string; minimum: string; symbol: string; chain: string };
  /** Every fee of the bridge in dollars, Gloam's own (`appFee`) in it. */
  feeUsd: number;
  appFee: { bps: number; usd: number } | null;
  timeSec: number;
  bitcoin: boolean;
};

/** The bridge's fee without Gloam's part, and Gloam's part (web bridgeFeeLines). */
export function bridgeFees(q: Pick<BridgeQuote, 'feeUsd' | 'appFee'>): { bridge: number; gloam: { bps: number; usd: number } | null } {
  return { bridge: Math.max(Math.round((q.feeUsd - (q.appFee?.usd ?? 0)) * 100) / 100, 0), gloam: q.appFee };
}

export type BridgeAsk = { from: BridgeSource; coin: BridgeCoin; amount: string; land: BridgeLand; wallet: string; refundTo?: string };

/**
 * Why this answer must not be shown for this order, or null when it fits: a
 * deposit address of the source chain's kind, for this coin, this exact amount,
 * from this chain, landing on the network asked for, and no transaction to sign.
 */
export function quoteProblem(q: BridgeQuote, a: BridgeAsk): string | null {
  const off = "The bridge's answer didn't match what you asked for. Nothing was sent. Try again.";
  if (!/^0x[0-9a-fA-F]{64}$/.test(q.requestId)) return off;
  if (!validSourceAddress(a.from.kind, q.depositAddress)) return off;
  if (a.from.kind === 'evm' && q.depositAddress.toLowerCase() === a.wallet.toLowerCase()) return off;
  if (q.tx) return off;
  if (Number(q.send.chainId) !== a.from.id || q.send.symbol !== a.coin.symbol || q.send.amount !== a.amount.trim()) return off;
  if (q.receive.chain !== a.land.name) return off;
  return null;
}

/** Ask gloam.trade for a deposit address. It checks the amount, the bounds and Relay's answer. */
export async function requestBridgeQuote(a: BridgeAsk): Promise<BridgeQuote> {
  let res: TimedReply;
  try {
    res = await timedFetch(`${GLOAM_ORIGIN}/api/bridge/quote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chainId: a.from.id,
        symbol: a.coin.symbol,
        network: a.land.key,
        amount: a.amount.trim(),
        recipient: a.wallet,
        ...(a.from.kind === 'evm' ? {} : { refundTo: a.refundTo?.trim() ?? '' }),
      }),
    });
  } catch {
    throw new Error("Couldn't reach the bridge. Check your connection and try again.");
  }
  const json = res.json as { ok?: boolean; data?: BridgeQuote; error?: { message?: string } } | null;
  if (!res.ok || !json?.ok || !json.data) throw new Error(json?.error?.message ?? "The bridge couldn't make a route right now. Try again.");
  const problem = quoteProblem(json.data, a);
  if (problem) throw new Error(problem);
  return json.data;
}

/** An order that lands as SOL at a private account's own address on Solana (web SolanaBridgeQuote). */
export type SolQuote = Omit<BridgeQuote, 'tx' | 'send' | 'receive'> & {
  evmTxs: unknown;
  send: Omit<BridgeQuote['send'], 'chain'>;
  receive: { amount: string; minimum: string; symbol: string; assetId: string; decimals: number; usd?: number | null };
  refundTo: string;
};
/** `account`: the private account's own address. `refundTo`: the Gloam wallet, on the network it leaves. */
export type SolAsk = { from: BridgeSource; coin: BridgeCoin; amount: string; account: string; refundTo: string };

/** Why this answer must not be used for this order, or null: the same as quoteProblem, for SOL. A price alone names no address. */
export function solQuoteProblem(q: SolQuote, a: SolAsk, preview: boolean): string | null {
  const off = "The bridge's answer didn't match what you asked for. Nothing was sent. Try again.";
  if (!/^0x[0-9a-fA-F]{64}$/.test(q.requestId) || q.evmTxs) return off;
  if (Number(q.send?.chainId) !== a.from.id || q.send.symbol !== a.coin.symbol || q.send.amount !== a.amount.trim()) return off;
  if (q.receive?.assetId !== SOL_LANDS.token || q.receive.symbol !== SOL_LANDS.symbol || q.receive.decimals !== 9 || !/^\d+(\.\d{1,9})?$/.test(q.receive.amount)) return off;
  if (preview) return null;
  if (!isAddress(q.depositAddress, { strict: false }) || q.depositAddress.toLowerCase() === a.refundTo.toLowerCase() || q.refundTo.toLowerCase() !== a.refundTo.toLowerCase()) return off;
  return null;
}

/** Ask gloam.trade for a deposit address whose money lands as SOL at a private account on Solana. `preview`: only its price, which opens no address. */
export async function requestSolQuote(a: SolAsk, preview = false): Promise<SolQuote> {
  let res: TimedReply;
  try {
    res = await timedFetch(`${GLOAM_ORIGIN}/api/bridge/solana`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chainId: a.from.id, symbol: a.coin.symbol, asset: SOL_LANDS.token, amount: a.amount.trim(), recipient: a.account, refundTo: a.refundTo, ...(preview ? { preview: true } : {}) }),
    });
  } catch {
    throw new Error("Couldn't reach the bridge. Check your connection and try again.");
  }
  const json = res.json as { ok?: boolean; data?: SolQuote; error?: { message?: string } } | null;
  if (!res.ok || !json?.ok || !json.data) throw new Error(json?.error?.message ?? "The bridge couldn't make a route right now. Try again.");
  const problem = solQuoteProblem(json.data, a, preview);
  if (problem) throw new Error(problem);
  return json.data;
}

export type BridgeStage = 'waiting' | 'moving' | 'done' | 'failed' | 'refunded';

/** Where an order stands. A network hiccup reads as no answer (null), never as a stage. */
export async function bridgeStatus(requestId: string, depositAddress: string): Promise<{ stage: BridgeStage; outTx: string | null } | null> {
  try {
    const q = `requestId=${encodeURIComponent(requestId)}&depositAddress=${encodeURIComponent(depositAddress)}`;
    const res = await timedFetch(`${GLOAM_ORIGIN}/api/bridge/status?${q}`);
    const json = res.json as { ok?: boolean; data?: { stage?: unknown; outTx?: unknown } } | null;
    const stage = json?.data?.stage;
    if (!res.ok || !json?.ok || !['waiting', 'moving', 'done', 'failed', 'refunded'].includes(String(stage))) return null;
    return { stage: stage as BridgeStage, outTx: typeof json.data?.outTx === 'string' ? json.data.outTx : null };
  } catch {
    return null;
  }
}

/** When it should arrive, in words (web BridgeIn). */
export function arrivesIn(q: Pick<BridgeQuote, 'bitcoin' | 'timeSec'>): string {
  if (q.bitcoin) return 'After Bitcoin confirms, usually 10 to 30 min';
  if (q.timeSec > 0 && q.timeSec < 60) return 'In under a minute';
  return `In about ${Math.max(1, Math.round(q.timeSec / 60))} min`;
}

/**
 * An order the phone keeps until it lands, so closing the app mid-way never
 * loses track of it. Not a secret: the address and request are Relay's, and
 * the wallet it lands in is public.
 */
export type OpenBridge = {
  requestId: string;
  depositAddress: string;
  from: string;
  symbol: string;
  amount: string;
  land: string;
  landChainId: number;
  /** The stablecoin it lands as, so "Add it privately" opens on it. */
  landToken: string;
  receiveSymbol: string;
  at: number;
  /** The Gloam wallet it lands in, so another account signed in on this phone never sees it. */
  wallet?: string;
  /** Let go of while nothing had reached its address. It shows again only if money does. */
  dropped?: true;
};

export const OPEN_BRIDGE_KEY = 'gloam.bridge.open';
/** How long an unfinished order is offered again: Bitcoin can take a while, a forgotten one shouldn't linger. */
export const OPEN_BRIDGE_TTL_MS = 2 * 24 * 3600 * 1000;

/**
 * A kept order still worth offering to the account signed in now: not expired, and
 * made for this wallet. One kept before orders named their wallet counts for anyone.
 */
export function openFor(o: OpenBridge | null | undefined, wallet: string | null | undefined, now = Date.now()): o is OpenBridge {
  if (!o?.requestId || now - o.at >= OPEN_BRIDGE_TTL_MS) return false;
  return !o.wallet || (Boolean(wallet) && o.wallet.toLowerCase() === wallet!.toLowerCase());
}

/**
 * The bridge was paused on 1 January 2027 and asks that nothing more is sent to an
 * address it gave out before then. Such an order is still followed, in case it was paid.
 */
export const BRIDGE_ADDRESSES_SINCE = Date.UTC(2027, 0, 1, 16);
export const addressRetired = (o: Pick<OpenBridge, 'at'>) => o.at < BRIDGE_ADDRESSES_SINCE;

/** What is kept, as a list. An app from before kept one order on its own. */
export function bridgesIn(kept: unknown): OpenBridge[] {
  const list = Array.isArray(kept) ? kept : [kept];
  return list.filter((o): o is OpenBridge => typeof (o as OpenBridge | null)?.requestId === 'string' && typeof (o as OpenBridge).at === 'number');
}

/** One more kept, newest first. The expired ones go. */
export const withBridge = (list: readonly OpenBridge[], o: OpenBridge, now = Date.now()): OpenBridge[] =>
  [o, ...list.filter((x) => x.requestId !== o.requestId && now - x.at < OPEN_BRIDGE_TTL_MS)].slice(0, 20);

/**
 * What a kept order is called in Add money. Null hides it: one that was let go
 * of stays out of the list unless money reached its address after all. Never
 * "on its way" before something has arrived there, or before anyone has looked.
 */
export function bridgeRow(o: OpenBridge, stage: BridgeStage | null): { title: string; sub: string } | null {
  if (o.dropped && (stage === null || stage === 'waiting')) return null;
  const what = `${commas(o.amount)} ${o.symbol}`;
  if (stage === 'waiting') return { title: `Waiting for ${what}`, sub: `Nothing has arrived from ${o.from} yet` };
  if (stage === 'moving') return { title: `On its way from ${o.from}`, sub: `${what}, to ${o.land}` };
  if (stage === 'done') return { title: "It's here", sub: `${what} from ${o.from}, in your Gloam wallet` };
  if (stage === 'refunded') return { title: 'Sent back', sub: `${what}, on ${o.from}` };
  if (stage === 'failed') return { title: "It didn't come over", sub: `${what} from ${o.from}` };
  return { title: `From ${o.from}`, sub: `Checking on ${what}` };
}
