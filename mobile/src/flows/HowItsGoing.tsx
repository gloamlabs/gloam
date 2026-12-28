import { View } from 'react-native';

import { Fact } from '@/components/Facts';
import { Lines } from '@/components/Lines';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { coins } from '@/data/amounts';
import { LINES } from '@/data/balanceLine';
import { dollars, moved, signed, wayOf } from '@/data/prices';
import { dayLabel } from '@/data/time';
import type { Cost, Trade } from '@/money/portfolio';

const HIDDEN = '••••';
/** The newest trades; all of them are in Activity. */
const SHOWN = 5;
const TALL = 44;

export type CoinStanding = { symbol: string; name: string; percent: number; /** What its price did over the week, as a fraction. */ week: number | null; cost: Cost | null; sold: number | null };

/** Thirty-six lines shared out by how much each coin is: the largest in ink, and each one after it a step shorter. */
function splitLines(standing: readonly CoinStanding[]): { heights: number[]; upTo: number } {
  let at = 0;
  const edges = standing.map((c) => (at += (c.percent / 100) * LINES));
  const whose = (i: number) => {
    const k = edges.findIndex((e) => i + 0.5 < e);
    return k < 0 ? standing.length - 1 : k;
  };
  const heights = Array.from({ length: LINES }, (_, i) => TALL - 9 * Math.min(4, whose(i)));
  return { heights, upTo: heights.filter((_, i) => whose(i) === 0).length };
}

/**
 * How the coins held are doing: the split between them, which did best, and what the ones
 * bought here cost against what they are worth. Only what the phone knows for sure: a coin
 * that came in another way has no price paid, and the page says so (money/portfolio).
 */
export function HowItsGoing({ standing, trades, sealed, onClose, onBack }: { standing: readonly CoinStanding[]; trades: readonly Trade[]; sealed: boolean; onClose: () => void; onBack: () => void }) {
  const held = standing.filter((c) => c.percent !== null && c.percent >= 0 && (c.percent > 0 || c.cost !== null));
  const split = splitLines(held);
  const byWeek = held.filter((c) => c.week !== null).sort((a, b) => b.week! - a.week!);
  const best = byWeek[0];
  const worst = byWeek.length > 1 ? byWeek[byWeek.length - 1] : undefined;
  const costs = standing.flatMap((c) => (c.cost ? [c.cost] : []));
  const paid = costs.reduce((t, c) => t + c.paid, 0);
  const now = costs.reduce((t, c) => t + c.now, 0);
  const sales = standing.flatMap((c) => (c.sold === null ? [] : [c.sold]));
  const sold = sales.reduce((t, x) => t + x, 0);
  const elsewhere = standing.some((c) => (c.cost ? c.cost.other > 0 : c.percent > 0));

  return (
    <Tray page title="How it’s going" stepKey="going" onClose={onClose} onBack={onBack}>
      <View style={{ paddingTop: 18 }}>
        {held.length > 1 ? (
          <View style={{ marginBottom: 26 }}>
            <T size={13} weight="medium" style={{ marginBottom: 12 }}>
              Split
            </T>
            <Lines heights={split.heights} lit={(i) => i < split.upTo} height={TALL} />
            <View style={{ marginTop: 8 }}>
              {held.map((c, i) => (
                <Fact key={c.symbol} first={i === 0} label={c.name} value={c.percent ? `${c.percent}%` : 'Under 1%'} />
              ))}
            </View>
          </View>
        ) : null}

        <T size={13} weight="medium" style={{ marginBottom: 2 }}>
          What you bought here
        </T>
        {costs.length ? (
          <>
            <Fact first label="You paid" value={sealed ? HIDDEN : dollars(paid)} />
            <Fact label="Worth now" value={sealed ? HIDDEN : dollars(now)} />
            <Fact label="Gain" value={<Gain by={now - paid} of={paid} sealed={sealed} />} />
          </>
        ) : null}
        {sales.length ? <Fact first={!costs.length} label="From what you sold" value={<Gain by={sold} sealed={sealed} />} /> : null}
        <T size={13} tone="soft" style={{ marginTop: 8 }}>
          {!trades.length
            ? 'Nothing yet. Once you buy a coin, what you paid and how it’s doing show here.'
            : elsewhere
              ? 'Coins you got another way have no price paid, so they aren’t counted here.'
              : 'By average price, fees included.'}
        </T>

        {best ? (
          <View style={{ marginTop: 26 }}>
            <T size={13} weight="medium" style={{ marginBottom: 2 }}>
              Prices this week
            </T>
            {[best, ...(worst ? [worst] : [])].map((c, i) => (
              <Fact
                key={c.symbol}
                first={i === 0}
                label={worst ? `${i === 0 ? 'Best' : 'Weakest'}, ${c.name}` : c.name}
                value={
                  <T size={14} weight="medium" tone={wayOf(c.week)}>
                    {moved(c.week)}
                  </T>
                }
              />
            ))}
          </View>
        ) : null}

        {trades.length ? (
          <View style={{ marginTop: 26 }}>
            <T size={13} weight="medium" style={{ marginBottom: 2 }}>
              {trades.length > SHOWN ? 'Latest trades' : 'Your trades'}
            </T>
            {[...trades]
              .reverse()
              .slice(0, SHOWN)
              .map((t, i) => (
                <Fact key={`${t.at}-${t.symbol}`} first={i === 0} label={`${t.units > 0 ? 'Bought' : 'Sold'} ${t.symbol}, ${dayLabel(t.at)}`} value={sealed ? HIDDEN : `${coins(Math.abs(t.units))} for ${dollars(t.usd)}`} />
              ))}
          </View>
        ) : null}
      </View>
    </Tray>
  );
}

/** Dollars up or down, and how far that is of what was paid. With amounts hidden only the share is left: it doesn't say how much. */
export function Gain({ by, of, sealed }: { by: number; of?: number; sealed: boolean }) {
  const share = of && of > 0 ? by / of : null;
  const way = share === null ? (Math.abs(by) < 0.005 ? 'soft' : by > 0 ? 'up' : 'down') : wayOf(share);
  if (sealed) {
    return (
      <T size={14} weight="medium" tone={share === null ? 'text' : way}>
        {share === null ? HIDDEN : moved(share)}
      </T>
    );
  }
  return (
    <T size={14} weight="medium" tone={way}>
      {share === null ? signed(by) : `${signed(by)} (${moved(share)})`}
    </T>
  );
}
