import type { Move } from '@/data/mock';

/**
 * Home's chart: what the private balance was at 36 moments up to now.
 *
 * Two rules keep it honest. The last line is always the balance on screen. And
 * where the past can't be told (it is still being read, or an account's payments
 * don't add up to what it holds) the value is null: a short tick, never a guess.
 */

export const LINES = 36;

export type Span = 'month' | 'year' | 'all';

/** One change to the balance in the vaults (money/balanceTrack), in dollars: up when a note came in, down when it was spent. */
export type TrackPoint = { at: number; usd: number; network: string; /** Which coin, and how much of it, with the same sign: for Invest (money/portfolio). */ symbol?: string; units?: number };

const DAY = 86_400_000;
/** Payments that add up to within this much of the balance add up: fees and rounding. */
const CLOSE = (usd: number) => Math.max(1, usd * 0.02);

/** What a settled payment did to an account's balance, in dollars. Null when its amount isn't known on this phone. */
export function change(m: Move): number | null {
  // Taken back by whoever sent it before it was accepted, or a link of ours that came home: it never counted.
  if (m.account?.back || m.account?.link?.used === 'taken') return 0;
  // A swap turns one coin into another.
  if (m.kind === 'swap') return 0;
  if (m.hiddenAmount) return null;
  return m.kind === 'in' || m.kind === 'add' ? m.usd : -m.usd;
}

type Input = {
  /** The balance on screen. */
  balance: number;
  /** The vaults' side: every change to it. Null while it isn't known. */
  track: readonly TrackPoint[] | null;
  /** Accounts outside the vaults (Solana, Starknet, Stellar): what they hold, and their payments, walked back from it. */
  rest?: { balance: number; moves: readonly Move[] };
  span: Span;
  now?: number;
};

export function balanceLine({ balance, track, rest, span, now = Date.now() }: Input): (number | null)[] {
  const moves = (rest?.moves ?? []).filter((m) => m.state !== 'arriving' && m.at <= now).sort((a, b) => b.at - a.at);
  const points = [...(track ?? [])].filter((p) => p.at <= now).sort((a, b) => a.at - b.at);
  const firstMove = moves[moves.length - 1]?.at ?? now;
  const first = Math.min(points[0]?.at ?? now, firstMove);
  const length = span === 'month' ? 30 * DAY : span === 'year' ? 365 * DAY : Math.max(7 * DAY, now - first);
  const start = now - length;

  // Undoing every payment of those accounts should leave nothing. When it doesn't, some are missing here.
  let left: number | null = rest?.balance ?? 0;
  let total = 0;
  for (const m of moves) {
    const d = change(m);
    left = left === null || d === null ? null : left - d;
    total += Math.abs(d ?? 0);
  }
  const whole = left !== null && Math.abs(left) <= CLOSE(total);

  const line: (number | null)[] = Array.from({ length: LINES }, () => null);
  let i = 0;
  let outside: number | null = rest?.balance ?? 0;
  for (let k = LINES - 1; k >= 0; k--) {
    const at = start + (length * k) / (LINES - 1);
    while (i < moves.length && moves[i]!.at > at) {
      const d = change(moves[i]!);
      outside = outside === null || d === null ? null : outside - d;
      i++;
    }
    if (k === LINES - 1) {
      line[k] = balance;
      continue;
    }
    if (track === null || outside === null) continue;
    const there = whole ? (moves.length && at < firstMove ? 0 : Math.max(0, outside)) : null;
    if (there === null) continue;
    let inside = 0;
    for (const p of points) {
      if (p.at > at) break;
      inside += p.usd;
    }
    line[k] = Math.max(0, inside) + there;
  }
  return line;
}

/** Each line's height, in points: a tick where there is nothing (or nothing known), the most ever held at `tall`. */
export function lineHeights(line: readonly (number | null)[], tall = 84, tick = 6): number[] {
  const top = Math.max(0, ...line.map((v) => v ?? 0));
  return line.map((v) => (top < 0.005 || v === null || v < 0.005 ? tick : tick + (tall - tick) * (v / top)));
}

/** No payments and no money: the chart of a wallet on its first day. */
export const NO_LINES: readonly number[] = Array.from({ length: LINES }, () => 6);
