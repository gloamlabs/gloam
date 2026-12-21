/**
 * A Solana account's private history (the Rings wallet's, solana.history) as
 * Activity rows: payments in and out, money added and cash outs, including the
 * ones made on gloam.trade or another phone.
 *
 * The parts of a move that only shift money between the account's own notes
 * (split, merge, ring entry, a transfer to itself) aren't rows, and neither is
 * a token Gloam doesn't list. A move this phone sent and wrote down (./moves)
 * keeps its own row, which knows who it went to and the fee; the history knows
 * neither, so its rows say only what it does (no fee, no recipient). Its time
 * comes from the slot clock (./solanaClock), never from asking a node about
 * the transaction. Pure rules, checked by scripts/selftest-chain-history.mts.
 */
import type { Coin, Move } from '../../data/mock';
import { CHAIN_ASSETS, CHAIN_NETWORK } from './assets';
import type { SolanaHistoryRow } from './types';

/** Who a private payment was from or to: the history never says. */
export const PRIVATE_PAYMENT = 'Private payment';
export const FROM_A_WALLET = 'From a wallet';
export const TO_A_WALLET = 'To a wallet';

const SEES = {
  in: 'Both private accounts show on chain. The amount and the token do not.',
  out: 'Both private accounts show on chain. The amount and the token do not.',
  add: 'The deposit is public: the wallet it came from and the amount. Where it goes after is not.',
  cashout: 'The amount and the address are public. That it came from you is not.',
} as const;

type Shown = keyof typeof SEES;

/** The row a history entry makes, or null for one that isn't a row. */
function kindOf(r: Pick<SolanaHistoryRow, 'kind' | 'direction'>): Shown | null {
  if (r.kind === 'privateTransfer') return r.direction === 'inbound' ? 'in' : r.direction === 'outbound' ? 'out' : null;
  if (r.kind === 'deposit') return r.direction === 'outbound' ? null : 'add';
  if (r.kind === 'publicWithdrawal') return r.direction === 'inbound' ? null : 'cashout';
  return null;
}

const DIGITS = /^\d+$/;
const SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{32,90}$/;

/**
 * Activity rows for account `id`'s history `rows`. `kept`: the transactions
 * this phone wrote down for the account (they keep their own rows). `when`:
 * a slot's time (ms). `prices`: dollar prices by coingecko id, for tokens that
 * aren't dollars; without one the row hides its amount rather than make one up.
 */
export function historyMoves(
  id: string,
  rows: readonly SolanaHistoryRow[],
  kept: ReadonlySet<string>,
  when: (slot: number) => number,
  prices: Readonly<Record<string, number>>,
): Move[] {
  const out: Move[] = [];
  for (const r of rows) {
    const kind = kindOf(r);
    if (!kind || kept.has(r.signature) || !SIGNATURE.test(r.signature)) continue;
    if (!DIGITS.test(r.amount) || !DIGITS.test(r.slot)) continue;
    const asset = CHAIN_ASSETS.solana.find((a) => a.id === r.asset);
    const amount = BigInt(r.amount);
    if (!asset || amount === 0n) continue;
    const whole = Number(amount) / 10 ** asset.decimals;
    const price = asset.stable ? 1 : asset.coingecko ? prices[asset.coingecko] : undefined;
    const usd = price === undefined ? null : whole * price;
    const coin: Coin = asset.symbol === 'USDT' ? 'USDT' : 'USDC';
    out.push({
      id: `acct-solana-${r.signature}-${r.index}-${id}`,
      kind,
      who: kind === 'add' ? FROM_A_WALLET : kind === 'cashout' ? TO_A_WALLET : PRIVATE_PAYMENT,
      at: when(Number(r.slot)),
      usd: usd ?? 0,
      ...(usd === null ? { hiddenAmount: true } : {}),
      coin,
      symbol: asset.symbol,
      network: CHAIN_NETWORK.solana,
      account: {
        // Being paid costs nothing; what a move cost the sender, the history doesn't say.
        fee: kind === 'in' ? 'Free' : null,
        got: null,
        explorer: `https://solscan.io/tx/${r.signature}`,
        sees: SEES[kind],
        history: true,
      },
    });
  }
  return out;
}
