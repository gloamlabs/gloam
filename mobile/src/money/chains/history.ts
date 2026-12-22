/**
 * A Solana or Starknet account's private history as Activity rows: payments in
 * and out, money added and cash outs, including the ones made on gloam.trade
 * or another phone.
 *
 * Solana (the Rings wallet's history, solana.history):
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
import { unitsText } from './rules';
import type { SolanaHistoryRow, StarknetHistoryTx } from './types';

/** Who a private payment was from or to: the history never says. */
export const PRIVATE_PAYMENT = 'Private payment';
export const FROM_A_WALLET = 'From a wallet';
export const TO_A_WALLET = 'To a wallet';

const SEES = {
  in: 'Both private accounts show on chain. The amount and the token do not.',
  out: 'Both private accounts show on chain. The amount and the token do not.',
  add: 'The deposit is public: the wallet it came from and the amount. Where it goes after is not.',
  // Solana shows the private account a cash out leaves (SDK solanaInfo, what shows on chain).
  cashout: 'Your private account, the address and the amount are public.',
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

/* ------------------------------------------------------------------ Starknet */

/**
 * Starknet (Starknet's discovery service, starknet.history), by gloam.trade's
 * rules (lib/starknetPrivacy/activity there): a transaction that paid this
 * account is the payer's, so only the payment shows (its fee and change are
 * theirs); an add shows what reached the private balance (its fee comes out
 * of it); the relay's fee is never a move of its own; notes merged inside the
 * account, a swap and the account's opening aren't rows. The history names
 * the other side, so rows do too; the relay's fee on a payment or cash out
 * shows when the transaction carries it. The time comes from the block clock
 * (./starknetClock), never from asking a node about the block.
 */
const STARKNET_SEES = {
  in: 'The amount does not show on chain. A first payment to someone shows their private account.',
  out: 'The amount does not show on chain. A first payment to someone shows their private account.',
  add: 'Adding money shows the account and the amount. Where it goes after does not.',
  cashout: 'The amount and the address are public. Which private account it came from is not.',
} as const;

const TX_HEX = /^0x[0-9a-fA-F]{1,64}$/;

/** A Starknet hash or address as 0x and 64 hex digits, one spelling for every source. */
export function starknetHex(v: string): string {
  return `0x${BigInt(v).toString(16).padStart(64, '0')}`;
}

const shortHex = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/**
 * Activity rows for Starknet account `id` (its private address `self`) from
 * its history `txs`. `kept`: the transactions this phone wrote down for the
 * account, as starknetHex spells them (they keep their own rows). `when`: a
 * block's time (ms).
 */
export function starknetHistoryMoves(
  id: string,
  self: string,
  txs: readonly StarknetHistoryTx[],
  kept: ReadonlySet<string>,
  when: (block: number) => number,
): Move[] {
  const out: Move[] = [];
  let me: string | null = null;
  try {
    me = starknetHex(self);
  } catch {
    return out;
  }
  for (const t of txs) {
    if (!t || typeof t.tx !== 'string' || !TX_HEX.test(t.tx) || !Number.isSafeInteger(t.block) || t.block <= 0 || !Array.isArray(t.actions)) continue;
    const tx = starknetHex(t.tx);
    if (kept.has(tx)) continue;
    const at = when(t.block);
    const explorer = `https://voyager.online/tx/${tx}`;
    const listed = (a: StarknetHistoryTx['actions'][number]) => {
      const asset = a.asset ? CHAIN_ASSETS.starknet.find((x) => x.id === a.asset) : undefined;
      if (!asset || typeof a.amount !== 'string' || !DIGITS.test(a.amount) || BigInt(a.amount) === 0n) return null;
      return { asset, amount: BigInt(a.amount) };
    };
    const other = (a: StarknetHistoryTx['actions'][number]) => {
      try {
        return a.other && TX_HEX.test(a.other) ? starknetHex(a.other) : null;
      } catch {
        return null;
      }
    };
    const row = (i: number, kind: Shown, asset: (typeof CHAIN_ASSETS.starknet)[number], amount: bigint, who: string, fee: bigint | null): Move => ({
      id: `acct-starknet-${tx}-${i}-${id}`,
      kind,
      who,
      at,
      usd: asset.stable ? Number(amount) / 10 ** asset.decimals : 0,
      ...(asset.stable ? {} : { hiddenAmount: true }),
      coin: asset.symbol === 'USDT' ? 'USDT' : 'USDC',
      symbol: asset.symbol,
      network: CHAIN_NETWORK.starknet,
      account: {
        fee: kind === 'in' ? 'Free' : fee !== null && fee > 0n ? `${unitsText(fee, asset.decimals, asset.stable)} ${asset.symbol}` : null,
        got: null,
        explorer,
        sees: STARKNET_SEES[kind],
        history: true,
      },
    });

    const received = t.actions.map((a, i) => [a, i] as const).filter(([a]) => a.type === 'transferReceived');
    if (received.length) {
      // Paid by another account: its transaction, so anything else in it (its fee, its change) is theirs.
      for (const [a, i] of received) {
        const got = listed(a);
        const from = other(a);
        if (!got || !from || from === me) continue;
        out.push(row(i, 'in', got.asset, got.amount, shortHex(from), null));
      }
      continue;
    }
    const feeOf = (assetId: string) =>
      t.actions.reduce((sum, a) => (a.type === 'fee' && a.asset === assetId && typeof a.amount === 'string' && DIGITS.test(a.amount) ? sum + BigInt(a.amount) : sum), 0n);
    t.actions.forEach((a, i) => {
      const got = listed(a);
      if (!got) return;
      const to = other(a);
      const fee = feeOf(got.asset.id);
      if (a.type === 'deposit') {
        // An add's fee comes out of what is added (inside its proof): the private balance grows by the rest.
        out.push(row(i, 'add', got.asset, got.amount > fee ? got.amount - fee : got.amount, to ? `From ${shortHex(to)}` : FROM_A_WALLET, null));
      } else if (a.type === 'withdrawal') {
        out.push(row(i, 'cashout', got.asset, got.amount, to ? `To ${shortHex(to)}` : TO_A_WALLET, fee));
      } else if (a.type === 'transferSent' && to && to !== me) {
        out.push(row(i, 'out', got.asset, got.amount, shortHex(to), fee));
      }
      // fee: the relay's, shown on its move. transferSelf: notes merged inside the account. swap, register: not money moved.
    });
  }
  return out;
}

