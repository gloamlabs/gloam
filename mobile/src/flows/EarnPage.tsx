import { useState } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { Amount } from '@/components/Amount';
import { Button } from '@/components/Button';
import { CoinPile } from '@/components/CoinPile';
import { Dial } from '@/components/Dial';
import { Fact } from '@/components/Facts';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { backAfter, CASH_OUT_FEE_PERCENT, daysToCover } from '@/data/fees';
import { usd } from '@/data/mock';
import { MARGIN } from '@/theme';

const PILE = 9;
/** With no cash to choose from (or with amounts hidden), the page works on a round thousand and says so. */
const SAY = 1000;

const dollars = (v: number) => {
  const { whole, cents } = usd(v);
  return `$${whole}.${cents}`;
};

/**
 * Yields: how much of your cash to lend, and what that would come to. The rate is read from
 * Aave (money/earnRate) and the rest is arithmetic on it, with both fees taken off. Nothing is lent from here yet:
 * the button is off and the line above it says so.
 */
export function EarnPage({ rate, cash, sealed, onClose }: { rate: { apy: number; says: string } | null; cash: number; sealed: boolean; onClose: () => void }) {
  const width = useWindowDimensions().width - MARGIN * 2;
  const example = sealed || cash < 1;
  const most = example ? SAY : cash;
  const [part, setPart] = useState(0.5);
  // Whole dollars, except all of it, which is all of it.
  const amount = part >= 1 ? most : Math.round(most * part);
  const year = rate ? backAfter(amount, rate.apy, 1) - amount : 0;
  const cover = rate ? daysToCover(rate.apy) : null;
  return (
    <Tray
      page
      title="Yields"
      stepKey="earn"
      onClose={onClose}
      footer={
        <View style={{ gap: 14 }}>
          <T size={13} tone="soft" style={{ textAlign: 'center' }}>
            Not open yet. Nothing here moves your money.
          </T>
          <Button label="Start earning" large off onPress={() => {}} />
        </View>
      }>
      <View style={{ paddingTop: 18 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }}>
          <View style={{ gap: 26, marginBottom: -4 }}>
            <T size={28} weight="medium" tight>
              {'How much\nshould earn?'}
            </T>
            <View style={{ marginLeft: -2 }}>
              <Amount value={amount} size={46} still />
            </View>
          </View>
          <CoinPile coins={part > 0 ? Math.round(part * (PILE - 1)) + 1 : 0} room={PILE} width={66} />
        </View>
        <View style={{ marginTop: 12 }}>
          <Dial value={part} onChange={setPart} width={width} says={dollars(amount)} />
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 10 }}>
            <T size={13} tone="soft">
              $0
            </T>
            <T size={13} tone="soft">
              {example ? 'An example with $1,000' : `${dollars(most)} in Cash`}
            </T>
          </View>
        </View>
        <View style={{ marginTop: 20 }}>
          <Fact first label="Rate now" value={rate ? `${rate.says}% a year` : 'Not known yet'} />
          <Fact label="Fees" value={`${CASH_OUT_FEE_PERCENT} in, ${CASH_OUT_FEE_PERCENT} out`} />
          <Fact label="Earns them back in" value={cover ? `About ${cover} days` : 'Not known yet'} />
          <Fact label="In a year, after fees" value={rate ? `${year < 0 ? '−' : '+'}${dollars(Math.abs(year))}` : 'Not known yet'} />
        </View>
        <T size={13} weight="medium" style={{ marginTop: 16 }}>
          You can lose money
        </T>
        <T size={13} tone="soft" style={{ marginTop: 2 }}>
          The rate is what Aave pays on dollars today. It changes, and the place that borrows can fail.
        </T>
      </View>
    </Tray>
  );
}
