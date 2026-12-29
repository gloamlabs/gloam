/** Sample data for the first build. Nothing here touches a network. */
import type { Crossing } from '@/money/crossing';

export type Coin = 'USDC' | 'USDT' | 'USDG';

export type Holding = { symbol: string; name: string; network: string; usd: number; logo: number };

export const me = { name: 'duke', address: 'gloamr1q8x4m2v7k3t9p0s6d5f2h8j4l1z7c3n9b6v2x5' };

export const holdings: Holding[] = [
  { symbol: 'USDC', name: 'USD Coin', network: 'Base', usd: 2410, logo: require('../../assets/tokens/usdc.png') },
  { symbol: 'USDT', name: 'Tether', network: 'BNB Chain', usd: 1208.4, logo: require('../../assets/tokens/usdt.png') },
  { symbol: 'USDG', name: 'Global Dollar', network: 'Robinhood Chain', usd: 600, logo: require('../../assets/tokens/usdg.png') },
];

export const balance = holdings.reduce((s, h) => s + h.usd, 0);

export const coinLogo: Record<Coin, number> = {
  USDC: holdings[0].logo,
  USDT: holdings[1].logo,
  USDG: holdings[2].logo,
};

export type Move = {
  parts?: { received: number; count: number; complete: boolean };
  id: string;
  kind: 'in' | 'out' | 'add' | 'cashout' | 'swap';
  /** @name for people, "From your wallet" for adds, "To 0x…" for cash outs, "Claim link" for links. */
  who: string;
  /** When it happened (ms). */
  at: number;
  usd: number;
  state?: 'arriving';
  eta?: string;
  coin: Coin;
  note?: string;
  /** Who it went to in full (an @name or a whole address), for paying them again. */
  to?: string;
  /** A cash out whose `to` is the address as it was entered, so it can be offered again (money/payees). */
  again?: true;
  /** Real money: the token's own symbol (USDC.e, EURC, ETH) and network, when they differ from the sample coin's. */
  symbol?: string;
  network?: string;
  /** The amount can't be shown yet (a payment on its way that only gloam.trade can open). */
  hiddenAmount?: boolean;
  /** A cash out that lands on another network: where, about how much, and the bridge's order that says whether it arrived. */
  crossing?: Crossing;
  /** A @name this account claimed (the move paid for it). */
  claimed?: string;
  /** A swap: what it gave, two decimals ("100 USDG"); `usd`, `symbol` and `coin` are what came in. */
  gave?: { symbol: string; amount: string; /** The network it left, when that is another one. */ network?: string; /** How much of it, as a number. */ units?: number };
  /** How much of the coin came in or went out, as a number, where a coin's own past is told from it (money/portfolio). */
  units?: number;
  /** More of the same coin that went private with it and isn't part of the buy. */
  beside?: number;
  /** A coin sold from, or bought into, another network by moving it across (money/history foldTrips): in the open, unlike a private swap. */
  across?: true;
  /** A step of a buy on another network (money/farBuy): the buy's own row stands for it while that is on its way, and once it is done. */
  trip?: string;
  /**
   * A move from a private account on its own chain (Solana, Starknet, Stellar): its receipt, as the move
   * said it (money/chains/moves), or as the network's history says it
   * (money/chains/history, `history`), which knows no fee or what they got (null).
   */
  account?: {
    fee: string | null;
    got: string | null;
    explorer: string | null;
    sees: string;
    history?: true;
    /** Stellar: a payment received that waits for this account to accept it. */
    accept?: { account: string; payment: string };
    /** Stellar: a payment its sender took back before it was accepted. It never counted. */
    back?: true;
    /** A claim link this account made: the link (whoever holds it can claim it), the account to take it back into, and whether it was used. */
    link?: { url: string; account: string; paid: boolean; used?: 'claimed' | 'taken' };
  };
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const t = Date.now();

export const activity: Move[] = [
  { id: '1', kind: 'add', who: 'From your wallet', at: t, usd: 500, state: 'arriving', eta: 'About 2 min', coin: 'USDC' },
  { id: '2', kind: 'in', who: '@yomi', at: t - 3 * HOUR, usd: 250, coin: 'USDC', note: 'Design work' },
  { id: '3', kind: 'out', who: '@robin', at: t - DAY - 2 * HOUR, usd: 120, coin: 'USDT', note: 'Dinner' },
  { id: '4', kind: 'in', who: '@kris', at: t - 3 * DAY, usd: 1400, coin: 'USDG' },
  { id: '5', kind: 'cashout', who: 'To 0x7a3f…c21e', at: t - 3 * DAY - 4 * HOUR, usd: 300, coin: 'USDC' },
  { id: '6', kind: 'out', who: 'Claim link', at: t - 5 * DAY, usd: 40, coin: 'USDT' },
  { id: '7', kind: 'add', who: 'From 0x5b2e…91af', at: t - 8 * DAY, usd: 1000, coin: 'USDT' },
  { id: '8', kind: 'out', who: '@romeo', at: t - 9 * DAY - 5 * HOUR, usd: 75, coin: 'USDC', note: 'Tickets' },
  { id: '9', kind: 'in', who: '@yomi', at: t - 12 * DAY, usd: 180, coin: 'USDC' },
  { id: '10', kind: 'add', who: 'From your wallet', at: t - 15 * DAY, usd: 2000, coin: 'USDC' },
  { id: '11', kind: 'out', who: '@kris', at: t - 16 * DAY - 3 * HOUR, usd: 64.5, coin: 'USDG' },
  { id: '12', kind: 'cashout', who: 'To 0x91be…07d4', at: t - 21 * DAY, usd: 150, coin: 'USDC' },
];

/** The sample balance's own history, for Home's chart: what came and went over the last months. */
export const sampleTrack: { at: number; usd: number; network: string }[] = (
  [
    [92, 420, 'Base'],
    [64, 380, 'BNB Chain'],
    [47, -150, 'Base'],
    [29, 340, 'Base'],
    [27, -60, 'BNB Chain'],
    [24, 640, 'Robinhood Chain'],
    [21, -150, 'Base'],
    [18, 560, 'Base'],
    [16, -64.5, 'Robinhood Chain'],
    [15, 640, 'BNB Chain'],
    [12, 180, 'Base'],
    [9, -75, 'Base'],
    [8, 640, 'Base'],
    [5, -40, 'BNB Chain'],
    [3, 700, 'Base'],
    [1, -120, 'BNB Chain'],
    [0.2, 250, 'Base'],
  ] as const
).map(([days, usd, network]) => ({ at: t - days * DAY, usd, network }));

/** Letters and digits from a seed, standing in for a real link body until the SDK makes them. */
export function sampleCode(seed: string, n: number) {
  const abc = 'abcdefghijkmnpqrstuvwxyz23456789';
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  let out = '';
  for (let i = 0; i < n; i++) {
    h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
    out += abc[h % abc.length];
  }
  return out;
}

/** A short claim link, the same shape the web app makes: gloam.trade/c#<30 letters and digits>. */
export function claimLinkFor(m: { id: string; usd: number }) {
  return `https://gloam.trade/c#${sampleCode(`claim:${m.id}:${m.usd}`, 30)}`;
}

/** A proof link for one payment: gloam.trade/verify#proof=<proof>. */
export function proofLinkFor(m: { id: string }) {
  return `https://gloam.trade/verify#proof=${sampleCode(`proof:${m.id}`, 44)}`;
}


export function usd(n: number): { whole: string; cents: string } {
  const [w, c] = Math.abs(n).toFixed(2).split('.');
  return { whole: Number(w).toLocaleString('en-US'), cents: c };
}
