/**
 * A Solana, Starknet or Stellar account's private history as Activity rows: payments in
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
import { isUnseen } from './moves';
import { shortAddress, solanaCashOutSplit, unitsText } from './rules';
import type { SolanaHistoryRow, StarknetHistoryTx, StellarHistoryRow } from './types';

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

/** A cash out's fee leaves right after it: about ten minutes of slots, with room for a resend. */
const FEE_SLOTS = 3_000n;

/**
 * Gloam's 0.5% leaves in a transaction of its own, right after the cash out it is of
 * (gloam.trade's lib/solanaRings/activity). Which rows are such a fee, by the row they belong to.
 */
function feesOf(rows: readonly SolanaHistoryRow[]): { fees: ReadonlySet<SolanaHistoryRow>; of: ReadonlyMap<SolanaHistoryRow, bigint> } {
  const fees = new Set<SolanaHistoryRow>();
  const of = new Map<SolanaHistoryRow, bigint>();
  const real = rows.filter((r) => DIGITS.test(r.amount) && DIGITS.test(r.slot) && r.asset !== null);
  const inOrder = [...real].sort((a, b) => (a.slot === b.slot ? a.index - b.index : BigInt(a.slot) < BigInt(b.slot) ? -1 : 1));
  // The last money out: a fee is the very next.
  let last: SolanaHistoryRow | null = null;
  for (const r of inOrder) {
    const kind = kindOf(r);
    if (kind !== 'out' && kind !== 'cashout') continue;
    const after = last ? BigInt(r.slot) - BigInt(last.slot) : 0n;
    if (kind === 'cashout' && last && kindOf(last) === 'cashout' && !of.has(last) && last.mint === r.mint && after > 0n && after <= FEE_SLOTS && solanaCashOutSplit(BigInt(last.amount) + BigInt(r.amount), '').fee === BigInt(r.amount) && BigInt(r.amount) > 0n) {
      of.set(last, BigInt(r.amount));
      fees.add(r);
    } else last = r;
  }
  return { fees, of };
}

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
  const { fees, of } = feesOf(rows);
  for (const r of rows) {
    const kind = kindOf(r);
    if (!kind || kept.has(r.signature) || fees.has(r) || !SIGNATURE.test(r.signature)) continue;
    if (!DIGITS.test(r.amount) || !DIGITS.test(r.slot)) continue;
    const asset = CHAIN_ASSETS.solana.find((a) => a.id === r.asset);
    const fee = of.get(r) ?? null;
    // What left the balance, as every cash out's row has it: the fee is part of it.
    const amount = BigInt(r.amount) + (fee ?? 0n);
    if (!asset || amount === 0n) continue;
    const tokens = (u: bigint) => `${unitsText(u, asset.decimals, asset.stable)} ${asset.symbol}`;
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
      ...(asset.stable ? {} : { units: whole }),
      network: CHAIN_NETWORK.solana,
      account: {
        // Being paid costs nothing; what a move cost the sender, the history doesn't say.
        fee: kind === 'in' ? 'Free' : fee !== null ? `${tokens(fee)} (0.5%)` : null,
        got: fee !== null ? tokens(BigInt(r.amount)) : null,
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

/* ------------------------------------------------------------------- Stellar */

/**
 * Stellar (the vault's own records opened on this phone, stellar.history), by
 * gloam.trade's rules (lib/stellarPrivate/activity there): a payment received
 * waits until this account accepts it, since its sender can still take it back,
 * so it isn't counted before; one taken back never was. The vault never says who
 * a payment was from or to. The times come with the rows, from one list of the
 * whole vault that is the same for everyone.
 */
const STELLAR_SEES = {
  in: 'Stellar shows that a payment was made. Who paid, who was paid and the amount do not show.',
  out: 'Stellar shows that a payment was made. Who paid, who was paid and the amount do not show.',
  add: 'The wallet it came from and the amount are public. Where it goes after is not.',
  cashout: 'The amount and the address are public. Which private account it came from is not.',
} as const;
const STELLAR_OPEN_SEES = 'Whoever sent it can take it back until you accept it. It counts once you do.';

export const TO_ACCEPT = 'Waiting for you to accept';
export const TAKEN_BACK = 'Taken back by its sender';
const STELLAR_KIND: Record<StellarHistoryRow['label'], Shown> = { Shielded: 'add', Received: 'in', Sent: 'out', 'Cashed out': 'cashout' };
const STELLAR_TX = /^[0-9a-f]{64}$/;

export const stellarExplorer = (tx: string) => `https://stellar.expert/explorer/public/tx/${tx}`;

/**
 * Activity rows for Stellar account `id` from its history `rows`. `kept`: what
 * this phone wrote down for the account, which keeps its own rows: a link it made
 * is a payment here, and one it claimed a payment received. A record too old for
 * the list of times has no transaction to match it by, and a link can be paid
 * without its transaction being known: a kept move then takes one row of the same
 * kind and amount.
 */
const asRow = (kind: string) => (kind === 'link' ? 'out' : kind === 'claim' ? 'in' : kind);
export function stellarHistoryMoves(id: string, rows: readonly StellarHistoryRow[], kept: readonly { tx: string; kind: string; got: string; to?: string }[]): Move[] {
  const asset = CHAIN_ASSETS.stellar[0];
  const seen = new Set(rows.map((r) => r.tx));
  const byTx = new Set(kept.map((k) => `${asRow(k.kind)}:${k.tx}`));
  // A link still waiting for its payment (kept under its own name) has no row to take.
  const loose = kept.filter((k) => !seen.has(k.tx) && !(k.kind === 'link' && k.tx === k.to));
  const out: Move[] = [];
  for (const r of rows) {
    const kind = STELLAR_KIND[r.label];
    if (!kind || typeof r.key !== 'string' || !r.key || !DIGITS.test(r.amount) || BigInt(r.amount) === 0n) continue;
    // A row with no time can't be placed: it shows once the times can be read.
    if (typeof r.at !== 'number' || !Number.isFinite(r.at) || r.at <= 0) continue;
    if (r.tx && byTx.has(`${kind}:${r.tx}`)) continue;
    // The vault's record of a cash out is what the address got, after the fee.
    const i = loose.findIndex((k) => asRow(k.kind) === kind && k.got === r.amount && (!r.tx || isUnseen(k.tx)));
    if (i >= 0) {
      loose.splice(i, 1);
      continue;
    }
    const open = kind === 'in' && r.status === 'open';
    const back = kind === 'in' && r.status === 'taken back';
    const party = typeof r.party === 'string' && r.party ? r.party : null;
    // A cash out to another network pays a contract made for it, which names no one.
    const place = party && party.startsWith('G') ? shortAddress(party) : null;
    out.push({
      id: `acct-stellar-${r.key}-${id}`,
      kind,
      who: back
        ? TAKEN_BACK
        : kind === 'in'
          ? PRIVATE_PAYMENT
          : kind === 'out'
            ? r.people
              ? `Payroll, up to ${r.people} ${r.people === 1 ? 'person' : 'people'}`
              : PRIVATE_PAYMENT
            : kind === 'add'
              ? place
                ? `From ${place}`
                : FROM_A_WALLET
              : place
                ? `To ${place}`
                : party
                  ? 'To another network'
                  : TO_A_WALLET,
      at: r.at,
      usd: Number(BigInt(r.amount)) / 10 ** asset.decimals,
      coin: 'USDC',
      symbol: asset.symbol,
      network: CHAIN_NETWORK.stellar,
      ...(open ? { state: 'arriving' as const, eta: TO_ACCEPT } : {}),
      account: {
        fee: kind === 'in' ? 'Free' : null,
        got: null,
        explorer: r.tx && STELLAR_TX.test(r.tx) ? stellarExplorer(r.tx) : null,
        sees: open ? STELLAR_OPEN_SEES : back ? 'It was never part of your balance.' : STELLAR_SEES[kind],
        history: true,
        ...(open && r.payment ? { accept: { account: id, payment: r.payment } } : {}),
        ...(back ? { back: true as const } : {}),
      },
    });
  }
  return out;
}
