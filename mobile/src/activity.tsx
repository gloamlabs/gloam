import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';

import { balanceLine, type Span } from '@/data/balanceLine';
import { activity as seed, holdings, sampleTrack, type Move } from '@/data/mock';
import type { SavedBalance } from '@/lib/savedBalance';
import { useAuth } from '@/auth/Auth';
import { TURNKEY_LIVE } from '@/auth/config';
import { MONEY_LIVE } from '@/data/mode';
import { ALL, COIN_NETWORK } from '@/data/networks';
import { balanceRows, useChains } from '@/money/chains/ChainsProvider';
import { useBringIns } from '@/money/chains/BringInProvider';
import { useFarBuys } from '@/money/FarBuyProvider';
import { foldTrips } from '@/money/history';
import type { LastBalance } from '@/money/lastBalance';
import { useMoney } from '@/money/MoneyProvider';
import { useLastBalance } from '@/money/useLastBalance';
import { useSession } from '@/session';

/** The network filter's "everything" value. */
export { ALL };

/**
 * The private balance and its history, shared by home, history, receipts and
 * the network and balance trays. A new wallet starts empty; an imported one
 * shows the sample history. Every payment made here moves the coin it used.
 */
type Activity = {
  saved?: SavedBalance;
  save: (balance: SavedBalance | undefined) => void;
  moves: Move[];
  balance: number;
  /** One coin's balance (USDC, USDT, USDG). */
  coinBalance: (symbol: string) => number;
  /** The balance on one network, or on all of them. */
  balanceOn: (net: string) => number;
  /** What it was when it was last read whole, until this run has read it: for showing only (money/lastBalance). */
  last: LastBalance | null;
  /** What that balance was at 36 moments up to now (data/balanceLine); null where it can't be told. */
  lineOn: (net: string, span: Span) => (number | null)[];
  /** A payment made on this phone: shown at the top, and taken off (or added to) its coin. */
  record: (m: Move) => void;
};

type Book = { moves: Move[]; seeded: boolean; delta: Record<string, number> };

const Ctx = createContext<Activity>({ save: () => {}, moves: [], balance: 0, coinBalance: () => 0, balanceOn: () => 0, last: null, lineOn: () => [], record: () => {} });

function opening(empty: boolean): Book {
  return { moves: empty ? [] : seed, seeded: !empty, delta: {} };
}

export function ActivityProvider({ children }: { children: ReactNode }) {
  const { onboarded, fresh } = useSession();
  // Tab navigation replaces Home. Only the authenticated display snapshot
  // survives it, never backup keys, notes, or a previous account’s amounts.
  const auth = useAuth();
  const owner = onboarded && auth.signedIn === true ? auth.address : null;
  const [snapshot, save] = useState<SavedBalance>();
  const saved = owner && snapshot?.owner === owner ? snapshot : undefined;
  if (snapshot && !saved) save(undefined);

  const money = useMoney();
  const chains = useChains();
  // The vaults' answer (src/money) and the Solana and Starknet accounts' (src/money/chains).
  const real = useMemo(() => balanceRows(money.holdings, chains.holdings), [money.holdings, chains.holdings]);
  const last = useLastBalance({
    owner: MONEY_LIVE && owner && !money.preview ? owner.toLowerCase() : null,
    status: money.status,
    whole: money.status === 'ready' && !money.error && chains.settled && !chains.failed.length && chains.holdings.every((h) => h.usd !== null),
    rows: real,
  });
  // Money moving from the Gloam wallet into Starknet, until its own history there lists it.
  const { moves: coming } = useBringIns();
  // Buys paid for from another network: one row each, whatever steps they are made of.
  const { moves: buying, open: trips } = useFarBuys();
  // Real money never starts from the sample history.
  const empty = TURNKEY_LIVE || MONEY_LIVE || !onboarded || fresh;
  const [book, setBook] = useState<Book>(() => opening(empty));
  const [was, setWas] = useState(empty);

  // A new sign-in (or a sign-out) starts from that wallet's own history, in the same render.
  const [previousOwner, setPreviousOwner] = useState(owner);
  if (was !== empty || previousOwner !== owner) {
    setPreviousOwner(owner);
    setWas(empty);
    setBook(opening(empty));
  }

  const record = useCallback((m: Move) => {
    if (TURNKEY_LIVE) return;
    setBook((b) => {
      if (b.moves.some((x) => x.id === m.id)) return b;
      const sign = m.kind === 'out' || m.kind === 'cashout' ? -1 : m.kind === 'swap' ? 0 : 1;
      return { ...b, moves: [m, ...b.moves], delta: { ...b.delta, [m.coin]: (b.delta?.[m.coin] ?? 0) + sign * m.usd } };
    });
  }, []);

  const value = useMemo<Activity>(() => {
    if (MONEY_LIVE) {
      const rows = real;
      const coinBalance = (symbol: string) => rows.filter((h) => h.symbol === symbol).reduce((s, h) => s + h.usd, 0);
      const balanceOn = (net: string) => rows.filter((h) => net === ALL || h.network === net).reduce((s, h) => s + h.usd, 0);
      // History from the backup (and payments on their way), with anything made on this phone on top,
      // and what the Solana and Starknet accounts sent from this phone.
      const ids = new Set(book.moves.map((m) => m.id));
      const moves = [...book.moves, ...foldTrips([...money.moves.filter((m) => !ids.has(m.id)), ...chains.moves], trips), ...coming, ...buying].sort((a, b) => b.at - a.at);
      const lineOn = (net: string, span: Span) => {
        const here = (x: { network?: string }) => net === ALL || x.network === net;
        return balanceLine({
          balance: balanceOn(net),
          track: money.track?.filter(here) ?? null,
          // The accounts on their own chains keep no such record: their payments, walked back from what they hold.
          rest: { balance: balanceRows([], chains.holdings).filter(here).reduce((t, h) => t + h.usd, 0), moves: chains.moves.filter(here) },
          span,
        });
      };
      return { saved, save, moves, balance: balanceOn(ALL), coinBalance, balanceOn, last, lineOn, record };
    }
    const coinBalance = (symbol: string) => {
      const base = book.seeded ? (holdings.find((h) => h.symbol === symbol)?.usd ?? 0) : 0;
      return Math.max(0, base + (book.delta?.[symbol] ?? 0));
    };
    const balanceOn = (net: string) => holdings.filter((h) => net === ALL || h.network === net).reduce((s, h) => s + coinBalance(h.symbol), 0);
    const lineOn = (net: string, span: Span) =>
      balanceLine({ balance: balanceOn(net), track: book.seeded ? sampleTrack.filter((x) => net === ALL || x.network === net) : [], rest: { balance: 0, moves: book.seeded ? [] : book.moves.filter((m) => net === ALL || (m.network ?? COIN_NETWORK[m.coin]) === net) }, span });
    return { saved, save, moves: book.moves, balance: balanceOn(ALL), coinBalance, balanceOn, last: null, lineOn, record };
  }, [book, record, saved, real, last, money.moves, money.track, chains.holdings, chains.moves, coming, buying, trips]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useActivity() {
  return useContext(Ctx);
}

/** The development screens' stand-in: this in place of parts of the real one. */
export function ActivityPreview({ value, children }: { value: Partial<Activity>; children: ReactNode }) {
  const real = useContext(Ctx);
  return <Ctx.Provider value={{ ...real, ...value }}>{children}</Ctx.Provider>;
}
