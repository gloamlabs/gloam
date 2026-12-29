/**
 * A cash out that lands on another network, followed from the vault to the
 * address it was sent to. The bridge's order is kept with the phone's own
 * sealed record of the cash out, and gloam.trade says where it stands, the
 * same answer the web's cash out follows (app/api/bridge/status).
 */

/** How a cash out to another network ended: on the address, or back in the wallet it could be refunded to. */
export type CrossingEnd = 'done' | 'refunded' | 'failed';

/** What is kept with a cash out to another network. */
export type CrossingRecord = {
  /** The bridge's number for it, and the one-time address the vault paid. */
  order: string;
  address: string;
  /** What it lands as, and about how much of it, in base units. */
  symbol: string;
  got: string;
  decimals: number;
  end?: CrossingEnd;
  /** The transaction it landed with. */
  tx?: string;
};

/** The same, as a row carries it. One made before the app kept the order has only the network's name. */
export type Crossing = { chain: string } & Partial<CrossingRecord>;

/** Past this, one the bridge still calls waiting is said to be unconfirmed, not crossing. */
export const CROSSING_SURE_MS = 60 * 60_000;

/** The transaction where it landed, on that network's own explorer. */
const TX_PAGE: Readonly<Record<string, string>> = {
  Solana: 'https://solscan.io/tx/',
  Base: 'https://basescan.org/tx/',
  Ethereum: 'https://etherscan.io/tx/',
  Arbitrum: 'https://arbiscan.io/tx/',
  'BNB Chain': 'https://bscscan.com/tx/',
};
export const crossingPage = (chain: string, tx: string | undefined): string | null => (tx && TX_PAGE[chain] && /^[0-9A-Za-z]{32,128}$/.test(tx) ? TX_PAGE[chain] + tx : null);

/** What each step of it is called, once it has left the private balance. `own`: the network whose private account it left (Solana), where a refund goes back to that account's own address. */
export function crossingSteps(chain: string, to: string, end: CrossingEnd | null, own?: string): [string, string, string] {
  if (end === 'refunded') return ['Left your private balance', `Couldn't cross to ${chain}`, own ? `Back at your ${own} address` : 'Back in your Gloam wallet'];
  if (end === 'failed') return ['Left your private balance', `Couldn't cross to ${chain}`, own ? `Coming back to your ${own} address` : 'Coming back to your Gloam wallet'];
  return ['Left your private balance', `Crossing to ${chain}`, to ? `At ${to}` : `On ${chain}`];
}
