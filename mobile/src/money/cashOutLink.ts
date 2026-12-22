/**
 * Can this cash out be tied back to the person? A cash out shows its amount,
 * where it goes and when. Which deposit it came from stays hidden, unless one
 * of those gives it away:
 *
 *  - it goes to a wallet the person added money from (or their own Gloam wallet)
 *  - it is the amount they added or were paid, or within 1% of it
 *  - they added money only hours ago
 *
 * The rules are the web's (app/src/lib/cashOutPlan, cashOutPrivacy). Only the
 * notes on this phone are read, nothing leaves it, and nothing is ever blocked:
 * Review says it in the line where it otherwise says what stays hidden.
 */
import type { PhoneNote } from './vault/seal';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How far back money in counts. */
export const LINK_LOOKBACK_MS = 30 * DAY;
/** Money added this recently lines up by time alone, whatever the amount. */
export const RECENT_DEPOSIT_MS = 3 * HOUR;

type LinkNote = Pick<PhoneNote, 'id' | 'chainId' | 'asset' | 'amountWei' | 'createdAt' | 'source' | 'from' | 'sweepPending' | 'unfunded'>;

export type CashOutLink = {
  kind: 'wallet' | 'same' | 'close' | 'recent';
  /** One plain sentence. */
  text: string;
  /** A rounder, smaller amount that matches nothing recent, in base units. Only for an amount that matches. */
  insteadWei: bigint | null;
};

/** What a note says about money that came in, by its id: the web's rule (cashOutPlan moneyInKind). Change, splits, moves and swaps are not money in. */
function moneyIn(n: LinkNote): 'added' | 'paid' | null {
  if (n.source === 'chain') return null;
  if (/^\d{12,}-0x[0-9a-f]+$/i.test(n.id) || n.id.startsWith('vt-')) return 'added';
  return n.id.startsWith('imp-') ? 'paid' : null;
}

function wei(v: string): bigint {
  try {
    return BigInt(v || '0');
  } catch {
    return 0n;
  }
}

/** Within 1% of `base`. */
const near = (amount: bigint, base: bigint) => base > 0n && amount > 0n && (amount > base ? amount - base : base - amount) * 100n <= base;

/** "just now", "12 minutes ago", "about 2 hours ago", or "on Oct 22". */
function ago(at: number, now: number): string {
  const past = Math.max(0, now - at);
  if (past < MINUTE) return 'just now';
  if (past < HOUR) {
    const m = Math.floor(past / MINUTE);
    return m === 1 ? 'a minute ago' : `${m} minutes ago`;
  }
  if (past < DAY) {
    const h = Math.floor(past / HOUR);
    return h === 1 ? 'about an hour ago' : `about ${h} hours ago`;
  }
  return `on ${new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
}

/** Whole amounts people often use: 1, 2, 3, 4, 5, 6 and 7.5 times a power of ten, with 1.25, 1.5 and 2.5. In hundredths. */
const STEPS = [100n, 125n, 150n, 200n, 250n, 300n, 400n, 500n, 600n, 750n];

/** The largest common whole amount below `amount` that is near none of `ins`, and no less than half of it. */
function rounder(amount: bigint, ins: bigint[], decimals: number): bigint | null {
  const one = 10n ** BigInt(decimals);
  let best: bigint | null = null;
  for (let scale = 1n; scale * one <= amount; scale *= 10n) {
    for (const s of STEPS) {
      if ((s * scale) % 100n !== 0n) continue;
      const v = ((s * scale) / 100n) * one;
      if (v < one || v >= amount || v * 2n < amount || (best !== null && v <= best)) continue;
      if (!ins.some((x) => near(v, x))) best = v;
    }
  }
  return best;
}

/**
 * The plainest way this cash out could be tied to the person, or null. The
 * address first, since it says the most, then the amount (exact before close,
 * added before paid, newest first), then the time.
 */
export function cashOutLink(p: {
  notes: readonly LinkNote[];
  chainId: number;
  asset: string;
  decimals: number;
  /** A stablecoin: only these have amounts common enough to suggest one. */
  stable: boolean;
  amountWei: bigint;
  /** Where the money ends up (the recipient on the other chain, when it crosses). */
  to: string;
  /** The person's own Gloam wallet, which adds money from this phone. */
  owner: string;
  now?: number;
}): CashOutLink | null {
  const now = p.now ?? Date.now();
  const to = p.to.trim().toLowerCase();
  const isWallet = /^0x[0-9a-f]{40}$/.test(to);
  if (isWallet && to === p.owner.trim().toLowerCase()) {
    return { kind: 'wallet', text: 'This is your own Gloam wallet, so anyone can see this cash out is yours.', insteadWei: null };
  }

  const ins: { how: 'added' | 'paid'; amount: bigint; at: number }[] = [];
  const asset = p.asset.toLowerCase();
  for (const n of p.notes) {
    // Money that never reached the vault is not on chain, so there is nothing to match.
    if (n.sweepPending || n.unfunded) continue;
    const how = moneyIn(n);
    if (!how) continue;
    // The wallet a deposit came from is public for good, on any network, however long ago.
    if (isWallet && how === 'added' && n.from?.toLowerCase() === to) {
      return { kind: 'wallet', text: 'You added money from this wallet, so anyone can link this cash out to it.', insteadWei: null };
    }
    if (n.chainId !== p.chainId || n.asset?.toLowerCase() !== asset) continue;
    if (!Number.isFinite(n.createdAt) || n.createdAt > now || now - n.createdAt > LINK_LOOKBACK_MS) continue;
    const amount = wei(n.amountWei);
    if (amount > 0n) ins.push({ how, amount, at: n.createdAt });
  }
  if (p.amountWei <= 0n) return null;

  const rank = (m: (typeof ins)[number]) => (m.amount === p.amountWei ? 0 : 2) + (m.how === 'added' ? 0 : 1);
  const match = ins.filter((m) => near(p.amountWei, m.amount)).sort((a, b) => rank(a) - rank(b) || b.at - a.at)[0];
  if (match) {
    const same = match.amount === p.amountWei;
    const what = match.how === 'added' ? `you added ${ago(match.at, now)}, so anyone can link the two.` : `you were paid ${ago(match.at, now)}, so whoever paid you could spot it.`;
    return {
      kind: same ? 'same' : 'close',
      text: `${same ? 'This is the amount' : 'This is close to the amount'} ${what}`,
      insteadWei: p.stable ? rounder(p.amountWei, ins.map((m) => m.amount), p.decimals) : null,
    };
  }
  const recent = ins.filter((m) => m.how === 'added' && now - m.at <= RECENT_DEPOSIT_MS).sort((a, b) => b.at - a.at)[0];
  return recent ? { kind: 'recent', text: `You added money ${ago(recent.at, now)}. A cash out this soon is easy to line up with it.`, insteadWei: null } : null;
}
