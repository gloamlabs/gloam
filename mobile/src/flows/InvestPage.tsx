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
import { coins } from '@/data/amounts';
import { dollars, moved, wayOf } from '@/data/prices';
import { CoinPage, type HeldCoin } from '@/flows/CoinPage';
import { heldWeek, ways, weekLines, wentBy, type Market } from '@/money/coinMarkets';
import { useRows } from '@/money/rows';
import { tokenLogo } from '@/money/tokenLogo';
import { useMarkets } from '@/money/useMarkets';

type Props = {
  sealed: boolean;
  onSeal: (v: boolean) => void;
  onClose: () => void;
  /** Opens a private swap from cash into a coin, where swaps are open on this phone. */
  onBuy?: () => void;
  onSend: () => void;
  network?: string;
  /** Opens on the Buy step with this typed, or on a coin's page (dev screens). */
  buy?: string;
  coin?: string;
};

/**
 * Invest: the coins held besides cash, and the ones that could be. The lines are the last
 * seven days of everything held. A coin opens its own page (CoinPage). Prices are read live
 * (money/coinMarkets); when they can't be, the lines lie flat and no price is shown.
 */
export function InvestPage({ sealed, onSeal, onClose, onBuy, onSend, network, buy, coin }: Props) {
  const { height: screen } = useWindowDimensions();
  const hero = Math.round(Math.min(216, Math.max(HERO_H, screen * 0.23)));
  const markets = useMarkets();
  const rows = useRows().filter((r) => kindOf(r.symbol) === 'coins' && r.usd > 0 && (!network || r.network === network));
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
  const [step, setStep] = useState<'hold' | 'coin' | 'buy' | 'which'>(buy ? 'buy' : coin ? 'coin' : 'hold');
  /** Buy was opened from a coin's page, and goes back to it. */
  const [fromCoin, setFromCoin] = useState(false);
  const [typed, setTyped] = useState(buy ?? '0');
  const [shake, setShake] = useState(0);

  const market = (s: string | null) => markets?.find((m) => m.symbol === s);
  // With nothing held the lines are the first coin's, so the page says something on the first day too.
  const one = held.length ? undefined : markets?.[0];
  const week = one ? one.week : heldWeek(held, markets ?? []);
  const went = wentBy(week, one ? one.usd : total);
  const heights = week && week.length > 1 ? weekLines(week, LINES, hero - 100) : [...NO_LINES];
  const buying = market(picked) ?? market(held[0]?.symbol ?? null) ?? markets?.[0];
  const look = (symbol: string) => {
    setPicked(symbol);
    setStep('coin');
  };
  const looking = step === 'coin' ? market(picked) : undefined;

  if (looking) {
    return (
      <CoinPage
        m={looking}
        held={held.find((h) => h.symbol === looking.symbol)}
        sealed={sealed}
        onClose={onClose}
        onBack={() => setStep('hold')}
        onSend={onSend}
        onBuy={
          onBuy ??
          (() => {
            setFromCoin(true);
            setStep('buy');
          })
        }
      />
    );
  }

  if (step === 'which') {
    return (
      <Tray page title="Buy which coin" stepKey="which" onClose={onClose} onBack={() => setStep('buy')}>
        <View style={{ paddingTop: 14 }}>
          {(markets ?? []).filter((m) => !m.held || held.some((h) => h.symbol === m.symbol)).map((m) => (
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
        onBack={() => setStep(fromCoin ? 'coin' : 'hold')}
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
            {`About ${coins(gets)} ${buying.symbol}`}
          </T>
          <View style={{ marginTop: 22 }}>
            <CoinLine m={buying} onPress={() => setStep('which')} />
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
          <Button
            label="Buy"
            large
            flex
            off={!onBuy && !buying}
            onPress={
              onBuy ??
              (() => {
                setPicked(null);
                setFromCoin(false);
                setStep('buy');
              })
            }
          />
        </View>
      }>
      <View style={{ paddingTop: 18 }}>
        <BalanceHero
          title={one ? `One ${one.symbol} costs` : 'Worth now'}
          value={one ? one.usd : held.length ? total : null}
          sealed={sealed && !one}
          height={hero}
          heights={heights}
          ways={week && week.length > 1 ? ways(week, LINES) : undefined}
          onSeal={onSeal}
        />
        <T size={13} tone="soft" style={{ marginTop: 12 }}>
          {markets === null ? 'Reading prices' : week?.length ? 'The last 7 days  ' : markets.length ? 'No past prices for everything you hold' : 'Prices can’t be read right now'}
          {went === null ? null : (
            <T size={13} weight="medium" tone={wayOf(went)}>
              {moved(went)}
            </T>
          )}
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
                  sub={h.on.length === 1 ? `On ${h.on[0]!.network}` : `On ${h.on.length} networks`}
                  spoken={spokenAmount(h.usd, sealed)}
                  onPress={m ? () => look(h.symbol) : undefined}
                  right={<Figures top={sealed ? '••••' : dollars(h.usd)} day={m?.day ?? null} />}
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
