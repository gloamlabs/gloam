import { useMemo, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { Amount } from '@/components/Amount';
import { BalanceHero } from '@/components/BalanceHero';
import { HERO_H } from '@/components/BalanceLines';
import { Button } from '@/components/Button';
import { Fact } from '@/components/Facts';
import { Lines } from '@/components/Lines';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { LINES } from '@/data/balanceLine';
import { usd } from '@/data/mock';

/*
 * DESIGN ONLY. Nothing in the app lends money: these two pages are how it would look once
 * some of a balance is earning. Only app/dev-flows opens them, with made-up numbers.
 */

const dollars = (v: number) => {
  const { whole, cents } = usd(v);
  return `$${whole}.${cents}`;
};

/** Money that is earning: what it is worth, what it made, and what can go wrong. */
export function EarnRunning({ value, made, rate, onTakeOut, onAdd, onClose }: { value: number; made: number; rate: string; onTakeOut: () => void; onAdd: () => void; onClose: () => void }) {
  const { height: screen } = useWindowDimensions();
  const hero = Math.round(Math.min(216, Math.max(HERO_H, screen * 0.23)));
  const [sealed, setSealed] = useState(false);
  // A gentle climb: the lines say it grew, the figure under them says by how much.
  const heights = useMemo(() => Array.from({ length: LINES }, (_, i) => Math.round(18 + (hero - 118) * Math.pow(i / (LINES - 1), 1.7))), [hero]);
  return (
    <Tray
      page
      title="Yields"
      stepKey="running"
      onClose={onClose}
      footer={
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button label="Take out" kind="secondary" large flex onPress={onTakeOut} />
          <Button label="Add" large flex onPress={onAdd} />
        </View>
      }>
      <View style={{ paddingTop: 18 }}>
        <BalanceHero title="Earning" value={value} sealed={sealed} height={hero} heights={heights} onSeal={setSealed} />
        <View style={{ marginTop: 14 }}>
          <Fact first label="Rate now" value={`${rate}% a year`} />
          <Fact label="Made so far" value={sealed ? '••••' : `+${dollars(made)}`} />
          <Fact label="Getting it back" value="Any time, usually" />
        </View>
        <T size={13} weight="medium" style={{ marginTop: 16 }}>
          You can lose money
        </T>
        <T size={13} tone="soft" style={{ marginTop: 2 }}>
          Rates change, and the place that borrows can fail.
        </T>
      </View>
    </Tray>
  );
}

const TALL = 84;
const FULL = Array.from({ length: LINES }, () => TALL);

/** Taking it out when not all of it is there to take: the lines turn to ink as it comes back. */
export function EarnTakingOut({ total, back, onClose }: { total: number; back: number; onClose: () => void }) {
  const reached = Math.round((back / total) * LINES);
  const all = back >= total;
  return (
    <Tray page title="Yields" stepKey="out" onClose={onClose} footer={<Button label="Done" large onPress={onClose} />}>
      <View style={{ paddingTop: 18 }}>
        <T size={13} weight="medium" tone="soft">
          {all ? 'Back in Cash' : 'Taking out'}
        </T>
        <View style={{ marginTop: 4, marginLeft: -2 }}>
          <Amount value={total} size={46} />
        </View>
        <View style={{ marginTop: 44 }}>
          <Lines heights={FULL} lit={(i) => i < reached} height={TALL} />
        </View>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 16, marginTop: 12 }}>
          <T size={13} weight="medium">
            {`${dollars(back)} is back in Cash`}
          </T>
          {all ? null : (
            <T size={13} tone="soft">
              {`${dollars(total - back)} to come`}
            </T>
          )}
        </View>
        {all ? null : (
          <>
            <T size={18} weight="medium" style={{ marginTop: 34 }}>
              The rest has to wait
            </T>
            <T size={15} tone="soft" style={{ marginTop: 6 }}>
              Most of the money there is lent out right now. Yours comes back as it is repaid, and it keeps earning until then.
            </T>
          </>
        )}
      </View>
    </Tray>
  );
}
