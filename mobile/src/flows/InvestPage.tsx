import { useMemo, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { spokenAmount } from '@/components/Amount';
import { BalanceHero } from '@/components/BalanceHero';
import { HERO_H } from '@/components/BalanceLines';
import { Fact } from '@/components/Facts';
import { HoldingRow } from '@/components/HoldingRow';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { WordTabs } from '@/components/WordTabs';
import { LINES, lineHeights, NO_LINES } from '@/data/balanceLine';
import { kindOf } from '@/data/cash';
import { dollars, moved, signed, wayOf } from '@/data/prices';
import { dayLabel, time } from '@/data/time';
import { CoinPage, type HeldCoin } from '@/flows/CoinPage';
import { HowItsGoing, type CoinStanding } from '@/flows/HowItsGoing';
import { SwapFlow, type Trade } from '@/flows/SwapFlow';
import { useActivity } from '@/activity';
import { ways, weekLines, wentBy, type Market, type Span } from '@/money/coinMarkets';
import { buysAcross, sellsAcross } from '@/money/farBuy';
import { useChains } from '@/money/chains/ChainsProvider';
import { useMoney } from '@/money/MoneyProvider';
import { coinTrack, costOf, sharesOf, tradedAcross } from '@/money/portfolio';
import { useRows } from '@/money/rows';
import { tokenLogo } from '@/money/tokenLogo';
import { useMarkets } from '@/money/useMarkets';
import { useTradable } from '@/money/useTradable';
import { useWorth } from '@/money/useWorth';

type Props = {
  sealed: boolean;
  onSeal: (v: boolean) => void;
  onClose: () => void;
  onSend: () => void;
  /** Opens Add money, for someone with no cash to buy with. */
  onAdd?: () => void;
  network?: string;
  /** Opens on a coin's page, or on buying or selling it (dev screens). */
  coin?: string;
  side?: Trade['side'];
  /** Opens on how it's going (dev screens). */
  going?: boolean;
};

const SPANS: readonly { value: Span; label: string; spoken: string; said: string }[] = [
  { value: 'week', label: 'Week', spoken: 'The last week', said: 'this week' },
  { value: 'month', label: 'Month', spoken: 'The last month', said: 'this month' },
  { value: 'year', label: 'Year', spoken: 'The last year', said: 'this year' },
];

/**
 * Invest: the coins held besides cash, and the ones that could be. The lines are what they were
 * worth at each moment, coloured by what prices did, and the figure under them is prices' doing
 * alone: money added is not a gain (money/portfolio). A coin opens its own page (CoinPage), and is bought with cash
 * or sold back into it as a private swap (SwapFlow), where it trades. Prices are read live
 * (money/coinMarkets); when they can't be, the lines lie flat and no price is shown.
 */
export function InvestPage({ sealed, onSeal, onClose, onSend, onAdd, network, coin, side, going }: Props) {
  const { height: screen } = useWindowDimensions();
  const hero = Math.round(Math.min(216, Math.max(HERO_H, screen * 0.23)));
  const markets = useMarkets();
  const tradable = useTradable();
  const all = useRows();
  const rowsHeld = all.some((r) => r.usd > 0);
  const rows = all.filter((r) => kindOf(r.symbol) === 'coins' && r.usd > 0 && (!network || r.network === network));
  const held = useMemo(() => {
    const by = new Map<string, HeldCoin>();
    for (const r of rows) {
      const x = by.get(r.symbol) ?? { symbol: r.symbol, usd: 0, units: 0, on: [] };
      const on = x.on.some((o) => o.network === r.network) ? x.on.map((o) => (o.network === r.network ? { ...o, usd: o.usd + r.usd } : o)) : [...x.on, { network: r.network, usd: r.usd }];
      by.set(r.symbol, { ...x, usd: x.usd + r.usd, units: x.units === null || r.units === undefined ? null : x.units + r.units, on });
    }
    return [...by.values()].sort((a, b) => b.usd - a.usd);
  }, [rows]);
  const total = held.reduce((t, h) => t + h.usd, 0);
  const others = (markets ?? []).filter((m) => !m.held && !held.some((h) => h.symbol === m.symbol));
  const [picked, setPicked] = useState<string | null>(coin ?? null);
  const [step, setStep] = useState<'hold' | 'coin' | 'which' | 'trade' | 'swap' | 'going'>(side ? 'trade' : coin ? 'coin' : going ? 'going' : 'hold');
  const [span, setSpan] = useState<Span>('week');
  const money = useMoney();
  const [way, setWay] = useState<Trade['side']>(side ?? 'buy');
  /** Where buying or selling was opened from, and goes back to. */
  const [before, setBefore] = useState<'coin' | 'which' | 'hold'>('coin');

  const market = (s: string | null) => markets?.find((m) => m.symbol === s);
  // With nothing held the lines are the first coin's, so the page says something on the first day too.
  const one = held.length ? undefined : markets?.[0];
  const { moves } = useActivity();
  const chains = useChains();
  // The vaults' record of every coin, and the private accounts' own.
  const track = useMemo(() => (money.track ? [...money.track, ...coinTrack(chains.moves)].filter((p) => !network || p.network === network) : null), [money.track, chains.moves, network]);
  const trades = useMemo(() => [...(money.trades ?? []), ...tradedAcross(moves)].filter((t) => !network || t.network === network).sort((a, b) => a.at - b.at), [money.trades, moves, network]);
  const past = useWorth(held, track, markets, span);
  const worth = !one && past.state === 'ready' ? past.worth : null;
  const week = one && one.week.length > 1 ? one.week : null;
  const went = one ? wentBy(week, one.usd) : (worth?.change ?? null);
  const tall = hero - 100;
  // From nothing when there was next to nothing at some point; else from the lowest, so a quiet week doesn't look like a crash.
  const heights = week ? weekLines(week, LINES, tall) : worth ? (Math.min(...worth.line) < 0.4 * Math.max(...worth.line) ? lineHeights(worth.line, tall, 2) : weekLines(worth.line, LINES, tall)) : [...NO_LINES];
  const nameOf = (s: string) => market(s)?.name ?? s;
  const named = (symbols: string[]) => symbols.map(nameOf).join(' and ');
  const notes = worth ? [worth.asNow.length ? `Counts ${named(worth.asNow)} as held all along` : '', worth.flat.length ? `${named(worth.flat)} counted at today’s price` : ''].filter(Boolean).join('. ') : '';
  const old = markets?.find((m) => m.stale && m.at !== null)?.at ?? null;
  const shares = sharesOf(held);
  const shareOf = (s: string) => shares.find((x) => x.symbol === s)?.percent ?? 0;
  const costFor = (s: string) => {
    const h = held.find((x) => x.symbol === s);
    const price = h?.units ? h.usd / h.units : market(s)?.usd;
    return price && track ? costOf(s, h, price, track, trades) : { cost: null, sold: null };
  };
  /** Bought where it trades, or, for SOL, by moving cash to it. */
  const buyable = (s: string) => Boolean(tradable?.has(s) || (tradable?.size && buysAcross(s)));
  const sold = (markets ?? []).filter((m) => buyable(m.symbol) && (!m.held || held.some((h) => h.symbol === m.symbol)));
  /** The held ones that sell where they are: a coin trades on a network or two, not on every one it can be held on. SOL is sold by moving it across. */
  const sells = held.filter((h) => h.on.some((o) => tradable?.get(h.symbol)?.includes(o.network) || (tradable?.size && sellsAcross(o.network, h.symbol))) && market(h.symbol));
  const look = (symbol: string) => {
    setPicked(symbol);
    setStep('coin');
  };
  const trade = (as: Trade['side'], symbol: string, from: typeof before) => {
    setPicked(symbol);
    setWay(as);
    setBefore(from);
    setStep('trade');
  };
  const looking = step === 'coin' ? market(picked) : undefined;
  const trading = step === 'trade' ? market(picked) : undefined;

  if (trading && tradable) {
    return <SwapFlow key={`${way}-${trading.symbol}`} trade={{ side: way, coin: trading.symbol, name: trading.name, on: tradable.get(trading.symbol) ?? [] }} onBack={() => setStep(before)} onClose={onClose} onAdd={onAdd} />;
  }

  if (step === 'swap') return <SwapFlow onBack={() => setStep('hold')} onClose={onClose} />;

  if (looking) {
    const sellable = sells.some((h) => h.symbol === looking.symbol);
    const holds = held.find((h) => h.symbol === looking.symbol);
    return (
      <CoinPage
        m={looking}
        held={holds}
        cost={costFor(looking.symbol).cost}
        sealed={sealed}
        onClose={onClose}
        onBack={() => setStep('hold')}
        onSend={onSend}
        onBuy={buyable(looking.symbol) ? () => trade('buy', looking.symbol, 'coin') : undefined}
        onSell={sellable ? () => trade('sell', looking.symbol, 'coin') : undefined}
        closed={tradable && !buyable(looking.symbol) ? `${looking.name} can’t be bought here yet` : tradable && holds && !sellable ? `${looking.symbol} on ${holds.on.map((o) => o.network).join(' and ')} can’t be sold here yet` : undefined}
      />
    );
  }

  if (step === 'going') {
    const symbols = [...new Set([...shares.map((s) => s.symbol), ...trades.map((t) => t.symbol)])];
    const standing: CoinStanding[] = symbols.map((s) => ({ symbol: s, name: nameOf(s), percent: shareOf(s), week: wentBy(market(s)?.week ?? null, market(s)?.usd ?? 0), ...costFor(s) }));
    return <HowItsGoing standing={standing} trades={trades} sealed={sealed} onClose={onClose} onBack={() => setStep('hold')} />;
  }

  if (step === 'which') {
    return (
      <Tray page title={way === 'sell' ? 'Sell which coin' : 'Buy which coin'} stepKey="which" onClose={onClose} onBack={() => setStep('hold')}>
        <View style={{ paddingTop: 14 }}>
          {way === 'sell'
            ? sells.map((h) => (
                <HoldingRow
                  key={h.symbol}
                  logo={tokenLogo(h.symbol)}
                  name={nameOf(h.symbol)}
                  sub={`On ${h.on.length === 1 ? h.on[0]!.network : `${h.on.length} networks`}`}
                  spoken={spokenAmount(h.usd, sealed)}
                  onPress={() => trade('sell', h.symbol, 'which')}
                  right={<Figures top={sealed ? '••••' : dollars(h.usd)} day={market(h.symbol)?.day ?? null} />}
                />
              ))
            : sold.map((m) => <CoinLine key={m.symbol} m={m} onPress={() => trade('buy', m.symbol, 'which')} />)}
        </View>
      </Tray>
    );
  }

  return (
    <Tray
      page
      title="Invest"
      stepKey="invest"
      onClose={onClose}
      base={[
        {
          label: 'Buy',
          icon: 'down',
          off: !sold.length,
          go: () => {
            setWay('buy');
            setStep('which');
          },
        },
        ...(held.length
          ? [
              {
                label: 'Sell',
                icon: 'up' as const,
                off: !sells.length,
                go: () => {
                  setWay('sell');
                  // With one coin there is nothing to pick.
                  if (sells.length === 1) trade('sell', sells[0]!.symbol, 'hold');
                  else setStep('which');
                },
              },
            ]
          : []),
      ]}>
      <View style={{ paddingTop: 18 }}>
        <BalanceHero
          title={one ? `One ${one.symbol} costs` : 'Worth now'}
          value={one ? one.usd : held.length ? total : null}
          sealed={sealed && !one}
          height={hero}
          heights={heights}
          ways={week ? ways(week, LINES) : worth?.ways}
          onSeal={onSeal}
        />
        <T size={14} weight="medium" tone={went === null ? 'soft' : wayOf(went)} style={{ marginTop: 12 }}>
          {markets === null || (!one && held.length && past.state === 'reading') ? 'Reading prices' : !markets.length || (!one && past.state === 'none') ? 'Prices can’t be read right now' : went === null ? ' ' : `${wayOf(went) === 'soft' ? 'About the same' : one || sealed ? moved(went) : `${signed(worth!.gain)} (${moved(went)})`} ${one ? 'this week' : SPANS.find((s) => s.value === span)!.said}`}
        </T>
        {held.length ? <WordTabs options={SPANS} value={span} onChange={setSpan} /> : null}
        {old !== null ? (
          <T size={13} tone="soft" style={{ marginTop: held.length ? 0 : 4 }}>
            {`Prices from ${dayLabel(old).toLowerCase()}, ${time(old)}.`}
          </T>
        ) : null}
        {notes ? (
          <T size={13} tone="soft">
            {`${notes}.`}
          </T>
        ) : null}
        {held.length ? (
          <View style={{ marginTop: 6 }}>
            {held.map((h) => {
              const m = market(h.symbol);
              return (
                <HoldingRow
                  key={h.symbol}
                  logo={tokenLogo(h.symbol)}
                  name={m?.name ?? h.symbol}
                  sub={`${held.length > 1 ? `${shareOf(h.symbol) || 'Under 1'}%, on` : 'On'} ${h.on.length === 1 ? h.on[0]!.network : `${h.on.length} networks`}`}
                  spoken={spokenAmount(h.usd, sealed)}
                  onPress={m ? () => look(h.symbol) : undefined}
                  right={<Figures top={sealed ? '••••' : dollars(h.usd)} day={m?.day ?? null} />}
                />
              );
            })}
          </View>
        ) : null}
        <View style={{ marginTop: held.length ? 10 : 0 }}>
          {held.length || trades.length ? <Fact label="How it’s going" value="Gains and what you paid" onPress={() => setStep('going')} /> : null}
          {rowsHeld && tradable?.size ? <Fact label="Swap" value="One coin for another" onPress={() => setStep('swap')} /> : null}
        </View>
        {others.length ? (
          <View style={{ marginTop: held.length ? 16 : 14 }}>
            <T size={13} weight="medium" style={{ marginBottom: 4 }}>
              Prices today
            </T>
            {others.map((m) => (
              <CoinLine key={m.symbol} m={m} onPress={() => look(m.symbol)} />
            ))}
          </View>
        ) : null}
      </View>
    </Tray>
  );
}

function CoinLine({ m, onPress }: { m: Market; onPress: () => void }) {
  return <HoldingRow logo={tokenLogo(m.symbol)} name={m.name} sub={m.symbol === 'BNB' ? 'BNB Chain' : m.symbol} spoken={[dollars(m.usd), moved(m.day)].filter(Boolean).join(', ')} onPress={onPress} right={<Figures top={dollars(m.usd)} day={m.day} />} />;
}

/** What it is worth, and under it how far it moved in a day. */
function Figures({ top, day }: { top: string; day: number | null }) {
  return (
    <View style={{ alignItems: 'flex-end' }}>
      <T size={15} weight="medium">
        {top}
      </T>
      {day !== null ? (
        <T size={13} weight="medium" tone={wayOf(day)}>
          {moved(day)}
        </T>
      ) : null}
    </View>
  );
}
