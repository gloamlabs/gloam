import { useState } from 'react';
import { View } from 'react-native';

import { Amount } from '@/components/Amount';
import { Button } from '@/components/Button';
import { Candles } from '@/components/Candles';
import { Fact } from '@/components/Facts';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { WordTabs } from '@/components/WordTabs';
import { coins } from '@/data/amounts';
import { big, dollars, moved, movedBy, wayOf } from '@/data/prices';
import { Gain } from '@/flows/HowItsGoing';
import type { Cost } from '@/money/portfolio';
import { dayLabel, time } from '@/data/time';
import type { Market, Span } from '@/money/coinMarkets';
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
const TALL = 212;

const dayMonth = (at: number) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
const longDate = (at: number) => new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

/**
 * One coin: what it costs now and how it got there, what you hold of it, and what there is to
 * know. The price is public and always shown; what you hold hides with your other amounts.
 */
export function CoinPage({ m, held, cost, sealed, onClose, onBack, onSend, onBuy, onSell, closed }: { m: Market; held?: HeldCoin; /** What the part of it bought here cost, when that is known. */ cost?: Cost | null; sealed: boolean; onClose: () => void; onBack: () => void; onSend: () => void; onBuy?: () => void; onSell?: () => void; /** Why it can't be bought here, once that is known. */ closed?: string }) {
  const [span, setSpan] = useState<Span>('week');
  const [at, setAt] = useState<number | null>(null);
  const chart = useChart(m, span);
  const candles = chart.state === 'ready' ? chart.candles : null;
  const under = candles && at !== null ? (candles[at] ?? null) : null;
  const price = under?.close ?? m.usd;
  const since = chart.state === 'ready' ? chart.since : null;
  const said = since === null ? SPANS.find((s) => s.value === span)!.said : `since ${dayMonth(since - 1)}`;
  const change = chart.state === 'ready' ? chart.change : null;
  const line = change === null ? '' : wayOf(change) === 'soft' ? `About the same ${said}` : `${movedBy(m.usd, change)} (${moved(change)}) ${said}`;
  // A month is a candle a day and a year a candle every few, so only the closer looks have a time to give. One that closes at midnight is the day before's.
  const moment = under ? (span === 'day' || span === 'week' ? `${dayLabel(under.at)}, ${time(under.at)}` : longDate(under.at - 1)) : '';
  const went = under ? under.close / under.open - 1 : null;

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
        <View style={{ gap: 12 }}>
          {closed ? (
            <T size={13} tone="soft" style={{ textAlign: 'center' }}>
              {closed}
            </T>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 10 }}>
            {held && onSell ? <Button label="Sell" kind="secondary" large flex onPress={onSell} /> : held ? <Button label="Send" kind="secondary" large flex onPress={onSend} /> : null}
            <Button label={`Buy ${m.symbol}`} large flex off={!onBuy} onPress={() => onBuy?.()} />
          </View>
        </View>
      }>
      <View style={{ paddingTop: 18 }}>
        <T size={13} weight="medium" tone="soft" numberOfLines={1} adjustsFontSizeToFit>
          {under ? `Open ${dollars(under.open)}   High ${dollars(under.high)}   Low ${dollars(under.low)}` : `One ${m.symbol} costs`}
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
        <T size={14} weight="medium" tone={wayOf(under ? went : change)} style={{ marginTop: 2 }}>
          {under ? `${moved(went)}   ${moment}` : line || (chart.state === 'reading' ? 'Reading prices' : m.week.length ? 'These prices can’t be read right now' : 'No past prices for this one')}
        </T>
        <View style={{ marginTop: 14 }}>
          <Candles candles={candles} height={TALL} at={at} onAt={setAt} spoken={line ? `${m.name}, ${dollars(m.usd)}, ${line}` : `${m.name}, ${dollars(m.usd)}`} />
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
            {held.units !== null ? <Fact label="You hold" value={sealed ? HIDDEN : `${coins(held.units)} ${m.symbol}`} /> : null}
            {cost ? (
              <>
                <Fact label="You paid" value={sealed ? HIDDEN : `${dollars(cost.paid)}, about ${dollars(cost.paid / cost.units)} each`} />
                <Fact label="Gain" value={<Gain by={cost.gain} of={cost.paid} sealed={sealed} />} />
              </>
            ) : null}
            {held.on.length === 1 ? (
              <Fact label="Kept on" value={held.on[0]!.network} />
            ) : (
              held.on.map((x) => <Fact key={x.network} label={`On ${x.network}`} value={sealed ? HIDDEN : dollars(x.usd)} />)
            )}
            {cost && cost.other > 0 ? (
              <T size={13} tone="soft" style={{ marginTop: 6 }}>
                {`${sealed ? 'Some of it' : `${coins(cost.other)} ${m.symbol}`} came another way, so what you paid covers only what you bought here.`}
              </T>
            ) : null}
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
