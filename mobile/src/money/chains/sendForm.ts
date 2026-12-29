/**
 * The one sheet a send or cash out from an account on its own chain (Solana, Starknet, Stellar) happens on
 * (flows/ChainSendFlow): what is still missing, what is wrong and what is still
 * being checked, worked out as it is typed, so the slide shows as soon as
 * nothing stands in its way and stays locked until every check has answered.
 * Plain TypeScript. Checked by scripts/selftest-chain-send.mts.
 */
import type { ChainAsset } from './assets';
import { unitsText } from './rules';

export type SendForm = {
  asset: ChainAsset;
  /** As typed, and as base units (null when it doesn't read as an amount). */
  amount: string;
  value: bigint | null;
  balance: bigint;
  /** What Gloam takes on top of the amount, once the relay said. */
  fees: bigint;
  manyFees: boolean;
  /** The relay that sends every move on Starknet and Stellar. Null on Solana, which has none. */
  relay: 'reading' | 'off' | 'on' | null;
  /** A claim link goes to nobody in particular. */
  link: boolean;
  to: string;
  toProblem: string | null;
  /** Whether the address can be paid, as the network answers. Null where that isn't asked. */
  payee: 'reading' | 'closed' | 'failed' | 'ok' | null;
  /** The price to another network, for a cash out that lands on one. Short: the amount doesn't cover it. `why`: what the price service said, when it gave none. `amount`: why this much can't go there. */
  out: { name: string; price: 'reading' | 'off' | 'short' | 'ok'; why?: string; amount?: string | null } | null;
};

export type SendGate = {
  /** Wrong with the amount, with the address, or with neither (Gloam's relay is off). */
  amount: string | null;
  to: string | null;
  stuck: string | null;
  /** The field to fill in next. */
  missing: 'amount' | 'to' | null;
  /** Everything is filled in and nothing in it is wrong: the costs and the slide show. */
  complete: boolean;
  /** Complete, and every check has answered: it can slide. */
  ready: boolean;
};

function amountProblem(q: SendForm): string | null {
  const text = q.amount.trim();
  if (!text || text === '.') return null;
  if (q.value === null) {
    const places = /^[\d,]*\.(\d+)$/.exec(text)?.[1]?.length ?? 0;
    return places > q.asset.decimals ? `${q.asset.symbol} goes to ${q.asset.decimals} decimal places` : 'Not an amount';
  }
  if (q.value > q.balance) return 'More than you hold';
  if (q.relay !== 'reading' && q.value + q.fees > q.balance) {
    return `More than you hold, with Gloam’s ${q.manyFees ? 'fees' : 'fee'} of ${unitsText(q.fees, q.asset.decimals, q.asset.stable)} ${q.asset.symbol}`;
  }
  if (q.value > 0n && q.out?.amount) return q.out.amount;
  return q.value > 0n && q.out?.price === 'short' ? 'That is less than the transfer fee' : null;
}

export function sendGate(q: SendForm): SendGate {
  const amount = amountProblem(q);
  const to = q.link || !q.to ? null : (q.toProblem ?? (q.payee === 'closed' ? 'That address has no private account on Starknet yet, so it can’t be paid privately.' : null));
  const stuck = q.relay === 'off' ? 'Paused for a moment. Try again shortly.' : q.out?.price === 'off' ? q.out.why ?? `Cashing out to ${q.out.name} is paused for a moment. Try again shortly.` : null;
  const missing = !amount && !q.value ? ('amount' as const) : !q.link && !q.to ? ('to' as const) : null;
  const complete = !amount && !to && !missing;
  const checked = q.relay !== 'reading' && q.out?.price !== 'reading' && q.payee !== 'reading' && q.payee !== 'failed';
  return { amount, to, stuck, missing, complete, ready: complete && !stuck && checked };
}

/** What an account holds, in the order the sheet offers it: dollars first, the largest one on top. */
export function heldFirst(assets: readonly ChainAsset[], balances: Readonly<Record<string, bigint>>): ChainAsset[] {
  const units = (x: ChainAsset) => balances[x.id] ?? 0n;
  return assets
    .filter((x) => units(x) > 0n)
    .sort((a, b) => Number(b.stable) - Number(a.stable) || (a.stable ? (units(b) > units(a) ? 1 : units(b) < units(a) ? -1 : 0) : 0));
}
