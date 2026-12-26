import { useMemo, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { spokenAmount } from '@/components/Amount';
import { BalanceHero } from '@/components/BalanceHero';
import { HERO_H } from '@/components/BalanceLines';
import { Button } from '@/components/Button';
import { HoldingRow } from '@/components/HoldingRow';
import { Keypad, nextAmount, TypedAmount } from '@/components/Keypad';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { LINES, NO_LINES } from '@/data/balanceLine';
import { kindOf } from '@/data/cash';
import { usd } from '@/data/mock';
import { heldWeek, useMarkets, weekLines, type Market } from '@/money/coinMarkets';
import { useRows } from '@/money/rows';
import { tokenLogo } from '@/money/tokenLogo';

const dollars = (v: number) => {
  // A coin worth cents needs more than two places to say anything.
  if (v > 0 && v < 1) return `$${v.toPrecision(3)}`;
  const { whole, cents } = usd(v);
  return `$${whole}.${cents}`;
};
/** Plain numbers with a sign. Never red or green: a price that moved is not good or bad news to us. */
const moved = (d: number | null) => (d === null ? '' : `${d < 0 ? '−' : '+'}${Math.abs(d * 100).toFixed(1)}%`);

type Props = {
  sealed: boolean;
  onSeal: (v: boolean) => void;
  onClose: () => void;
  /** Opens a private swap from cash into a coin, where swaps are open on this phone. */
  onBuy?: () => void;
  onSend: () => void;
  network?: string;
  /** Opens on the Buy step with this typed (dev screens). */
  buy?: string;
};

/**
 * Invest: the coins held besides cash, and the ones that could be. The lines are the last
 * seven days: of everything held, or of the coin that is tapped. Prices are read live
 * (money/coinMarkets); when they can't be, the lines lie flat and no price is shown.
 */
export function InvestPage({ sealed, onSeal, onClose, onBuy, onSend, network, buy }: Props) {
  const { height: screen } = useWindowDimensions();
  const hero = Math.round(Math.min(216, Math.max(HERO_H, screen * 0.23)));
  const markets = useMarkets();
  const rows = useRows().filter((r) => kindOf(r.symbol) === 'coins' && r.usd > 0 && (!network || r.network === network));
  const held = useMemo(() => {
    const by = new Map<string, { symbol: string; usd: number; where: string[] }>();
    for (const r of rows) {
      const x = by.get(r.symbol) ?? { symbol: r.symbol, usd: 0, where: [] };
      by.set(r.symbol, { ...x, usd: x.usd + r.usd, where: [...new Set([...x.where, r.network])] });
    }
    return [...by.values()].sort((a, b) => b.usd - a.usd);
  }, [rows]);
  const total = held.reduce((t, h) => t + h.usd, 0);
  const others = (markets ?? []).filter((m) => !held.some((h) => h.symbol === m.symbol));
  const [picked, setPicked] = useState<string | null>(null);
  const [step, setStep] = useState<'hold' | 'buy' | 'coin'>(buy ? 'buy' : 'hold');
  const [typed, setTyped] = useState(buy ?? '0');
  const [shake, setShake] = useState(0);

  const market = (s: string | null) => markets?.find((m) => m.symbol === s);
  const one = market(picked) ?? (held.length ? undefined : markets?.[0]);
  const mine = held.find((h) => h.symbol === one?.symbol);
  const week = one ? one.week : heldWeek(held, markets ?? []);
  const heights = week && week.length > 1 ? weekLines(week, LINES, hero - 100) : [...NO_LINES];
  const buying = one ?? market(held[0]?.symbol ?? null) ?? markets?.[0];

  if (step === 'coin') {
    return (
      <Tray page title="Buy which coin" stepKey="coin" onClose={onClose} onBack={() => setStep('buy')}>
        <View style={{ paddingTop: 14 }}>
          {(markets ?? []).map((m) => (
            <CoinLine
              key={m.symbol}
              m={m}
              onPress={() => {
                setPicked(m.symbol);
                setStep('buy');
              }}
            />
          ))}
        </View>
      </Tray>
    );
  }

  if (step === 'buy' && buying) {
    const amount = Number(typed) || 0;
    const gets = amount / buying.usd;
    return (
      <Tray
        page
        title="Buy"
        stepKey="buy"
        onClose={onClose}
        onBack={() => setStep('hold')}
        footer={
          <View style={{ gap: 14 }}>
            <Keypad
              onKey={(k) => {
                const n = nextAmount(typed, k);
                if (n === null) setShake((s) => s + 1);
                else setTyped(n);
              }}
            />
            <T size={13} tone="soft" style={{ textAlign: 'center' }}>
              Buying isn’t open yet. Nothing here moves your money.
            </T>
            <Button label="Next" large off onPress={() => {}} />
          </View>
        }>
        <View style={{ paddingTop: 26 }}>
          <TypedAmount value={typed} shakeKey={shake} left />
          <T size={14} tone="soft" style={{ marginTop: 4 }}>
            {`About ${gets > 0 ? gets.toPrecision(4) : '0'} ${buying.symbol}`}
          </T>
          <View style={{ marginTop: 22 }}>
            <CoinLine m={buying} onPress={() => setStep('coin')} />
          </View>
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
      footer={
        <View style={{ flexDirection: 'row', gap: 10 }}>
          {held.length ? <Button label="Send" kind="secondary" large flex onPress={onSend} /> : null}
          <Button label={one ? `Buy ${one.symbol}` : 'Buy'} large flex off={!onBuy && !buying} onPress={onBuy ?? (() => setStep('buy'))} />
        </View>
      }>
      <View style={{ paddingTop: 18 }}>
        <BalanceHero
          title={one ? (mine ? `Your ${one.name}` : `${one.name}, one costs`) : 'Worth now'}
          value={one ? (mine?.usd ?? one.usd) : held.length ? total : null}
          sealed={sealed && (!one || !!mine)}
          height={hero}
          heights={heights}
          onSeal={onSeal}
        />
        <T size={13} tone="soft" style={{ marginTop: 12 }}>
          {markets === null ? 'Reading prices' : week ? `The last 7 days${one?.day != null ? `, ${moved(one.day)} today` : ''}` : 'Prices can’t be read right now'}
        </T>
        {held.length ? (
          <View style={{ marginTop: 14 }}>
            {held.map((h) => {
              const m = market(h.symbol);
              return (
                <HoldingRow
                  key={h.symbol}
                  logo={tokenLogo(h.symbol)}
                  name={m?.name ?? h.symbol}
                  sub={h.where.length === 1 ? `On ${h.where[0]}` : `On ${h.where.length} networks`}
                  spoken={spokenAmount(h.usd, sealed)}
                  on={one?.symbol === h.symbol}
                  onPress={m ? () => setPicked((x) => (x === h.symbol ? null : h.symbol)) : undefined}
                  right={<Figures top={sealed ? '••••' : dollars(h.usd)} under={moved(m?.day ?? null)} />}
                />
              );
            })}
          </View>
        ) : null}
        {others.length ? (
          <View style={{ marginTop: held.length ? 16 : 14 }}>
            <T size={13} weight="medium" style={{ marginBottom: 4 }}>
              Prices today
            </T>
            {others.map((m) => (
              <CoinLine key={m.symbol} m={m} on={one?.symbol === m.symbol} onPress={() => setPicked((x) => (x === m.symbol ? null : m.symbol))} />
            ))}
          </View>
        ) : null}
      </View>
    </Tray>
  );
}

function CoinLine({ m, on, onPress }: { m: Market; on?: boolean; onPress: () => void }) {
  return <HoldingRow logo={tokenLogo(m.symbol)} name={m.name} sub={m.symbol === 'BNB' ? 'BNB Chain' : m.symbol} spoken={dollars(m.usd)} on={on} onPress={onPress} right={<Figures top={dollars(m.usd)} under={moved(m.day)} />} />;
}

function Figures({ top, under }: { top: string; under: string }) {
  return (
    <View style={{ alignItems: 'flex-end' }}>
      <T size={15} weight="medium">
        {top}
      </T>
      {under ? (
        <T size={13} tone="soft">
          {under}
        </T>
      ) : null}
    </View>
  );
}
