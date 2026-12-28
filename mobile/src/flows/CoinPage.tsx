import { useState } from 'react';
import { View } from 'react-native';

import { Amount } from '@/components/Amount';
import { Button } from '@/components/Button';
import { Fact } from '@/components/Facts';
import { PriceLines } from '@/components/PriceLines';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { WordTabs } from '@/components/WordTabs';
import { LINES } from '@/data/balanceLine';
import { big, dollars, moved, movedBy, wayOf } from '@/data/prices';
import { dayLabel, time } from '@/data/time';
import { spread, type Market, type Span } from '@/money/coinMarkets';
import { useChart } from '@/money/useMarkets';

/** What is held of one coin, all of it and by network. */
export type HeldCoin = { symbol: string; usd: number; /** Null when one part of it doesn't say. */ units: number | null; on: { network: string; usd: number }[] };

const SPANS: readonly { value: Span; label: string; spoken: string; said: string }[] = [
  { value: 'day', label: 'Day', spoken: 'Price over the last day', said: 'today' },
  { value: 'week', label: 'Week', spoken: 'Price over the last week', said: 'this week' },
  { value: 'month', label: 'Month', spoken: 'Price over the last month', said: 'this month' },
  { value: 'year', label: 'Year', spoken: 'Price over the last year', said: 'this year' },
];
const HIDDEN = '••••';
const TALL = 136;

const longDate = (at: number) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
/** 0.5349, 12.05, 1,204: enough of a coin's own amount to know it by. */
const amountOf = (n: number) => n.toLocaleString('en-US', { maximumSignificantDigits: n < 1000 ? 4 : 6 });

/**
 * One coin: what it costs now and how it got there, what you hold of it, and what there is to
 * know. The price is public and always shown; what you hold hides with your other amounts.
 */
export function CoinPage({ m, held, sealed, onClose, onBack, onSend, onBuy }: { m: Market; held?: HeldCoin; sealed: boolean; onClose: () => void; onBack: () => void; onSend: () => void; onBuy: () => void }) {
  const [span, setSpan] = useState<Span>('week');
  const [at, setAt] = useState<number | null>(null);
  const chart = useChart(m, span);
  const points = chart.state === 'ready' ? chart.points : null;
  const under = points && at !== null ? spread(points, LINES)[at]! : null;
  const price = under?.usd ?? m.usd;
  const said = SPANS.find((s) => s.value === span)!.said;
  const change = chart.state === 'ready' ? chart.change : null;
  const line = change === null ? '' : wayOf(change) === 'soft' ? `About the same ${said}` : `${movedBy(m.usd, change)} (${moved(change)}) ${said}`;
  // A year is a price a day, so only the closer looks have a time to give.
  const moment = under ? (span === 'day' || span === 'week' ? `${dayLabel(under.at)}, ${time(under.at)}` : longDate(under.at)) : '';

  const about: [string, string][] = [
    ...(m.high && m.low ? [['Today’s range', `${dollars(m.low)} to ${dollars(m.high)}`] as [string, string]] : []),
    ...(m.traded ? [['Traded today', big(m.traded)] as [string, string]] : []),
    ...(m.worth ? [['Market value', big(m.worth)] as [string, string]] : []),
    ...(m.top ? [['Highest ever', `${dollars(m.top.usd)}, ${longDate(m.top.at)}`] as [string, string]] : []),
    ['Updated', m.at === null ? 'The last few minutes' : `${dayLabel(m.at)}, ${time(m.at)}`],
  ];

  return (
    <Tray
      page
      title={m.name}
      stepKey={`coin-${m.symbol}`}
      onClose={onClose}
      onBack={onBack}
      footer={
        <View style={{ flexDirection: 'row', gap: 10 }}>
          {held ? <Button label="Send" kind="secondary" large flex onPress={onSend} /> : null}
          <Button label={`Buy ${m.symbol}`} large flex onPress={onBuy} />
        </View>
      }>
      <View style={{ paddingTop: 18 }}>
        <T size={13} weight="medium" tone="soft">
          {`One ${m.symbol} costs`}
        </T>
        <View style={{ marginTop: 6, marginLeft: -2, minHeight: 52, justifyContent: 'center' }}>
          {price >= 1 ? (
            <Amount value={price} still />
          ) : (
            <T size={46} weight="medium" tight tnum={false} style={{ letterSpacing: -1.2 }}>
              {dollars(price)}
            </T>
          )}
        </View>
        <T size={14} weight={under ? 'regular' : 'medium'} tone={under ? 'soft' : wayOf(change)} style={{ marginTop: 2 }}>
          {under ? moment : line || (chart.state === 'reading' ? 'Reading prices' : m.week.length ? 'These prices can’t be read right now' : 'No past prices for this one')}
        </T>
        <View style={{ marginTop: 20 }}>
          <PriceLines points={points} height={TALL} at={at} onAt={setAt} spoken={line ? `${m.name}, ${dollars(m.usd)}, ${line}` : `${m.name}, ${dollars(m.usd)}`} />
        </View>
        {m.week.length ? (
          <WordTabs
            options={SPANS}
            value={span}
            onChange={(s) => {
              setAt(null);
              setSpan(s);
            }}
          />
        ) : null}

        {held ? (
          <View style={{ marginTop: 18 }}>
            <T size={13} weight="medium" style={{ marginBottom: 2 }}>
              Yours
            </T>
            <Fact first label="Worth" value={sealed ? HIDDEN : dollars(held.usd)} />
            {held.units !== null ? <Fact label="You hold" value={sealed ? HIDDEN : `${amountOf(held.units)} ${m.symbol}`} /> : null}
            {held.on.length === 1 ? (
              <Fact label="Kept on" value={held.on[0]!.network} />
            ) : (
              held.on.map((x) => <Fact key={x.network} label={`On ${x.network}`} value={sealed ? HIDDEN : dollars(x.usd)} />)
            )}
          </View>
        ) : null}

        <View style={{ marginTop: 18 }}>
          <T size={13} weight="medium" style={{ marginBottom: 2 }}>
            {`About ${m.name}`}
          </T>
          {about.map(([label, value], i) => (
            <Fact key={label} first={i === 0} label={label} value={value} />
          ))}
        </View>
      </View>
    </Tray>
  );
}
