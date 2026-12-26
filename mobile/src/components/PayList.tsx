import { Image } from 'expo-image';
import { useState, type ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';

import { Amount } from '@/components/Amount';
import { RibGlass } from '@/components/RibGlass';
import { T } from '@/components/T';
import { WordTabs } from '@/components/WordTabs';
import { usd } from '@/data/mock';
import { ease, MARGIN, usePalette } from '@/theme';

export type Payee = { face: number; name: string; job: string; pay: number };

const ROW = 64;
const VIEWS = [
  { value: 'you', label: 'You see' },
  { value: 'others', label: 'Others see' },
] as const;

const dollars = (v: number) => {
  const { whole, cents } = usd(v);
  return `$${whole}.${cents}`;
};

/** A payday from both sides: the total and the list you see, and the glass everyone else does. */
export function PayList({
  title,
  team,
  note,
  sub,
  right,
}: {
  title: string;
  team: readonly Payee[];
  /** Under the list, on your side. */
  note?: string;
  /** Under a name, instead of the job. */
  sub?: (x: Payee) => string;
  /** In place of a person's pay. */
  right?: (x: Payee) => ReactNode;
}) {
  const p = usePalette();
  const width = useWindowDimensions().width - MARGIN * 2;
  const [view, setView] = useState<'you' | 'others'>('you');
  const mine = view === 'you';
  const total = team.reduce((t, x) => t + x.pay, 0);
  return (
    <View style={{ paddingTop: 18 }}>
      <T size={13} weight="medium" tone="soft">
        {title}
      </T>
      <View style={{ height: 54, justifyContent: 'center', marginTop: 4, marginLeft: mine ? -2 : 0 }}>
        {mine ? (
          <Amount value={total} size={42} />
        ) : (
          <Animated.View entering={FadeIn.duration(260)}>
            <T size={42} weight="medium" tight tnum={false}>
              {`${team.length} payments`}
            </T>
          </Animated.View>
        )}
      </View>
      <View style={{ marginTop: 6 }}>
        <WordTabs options={VIEWS} value={view} onChange={setView} />
      </View>
      <View style={{ marginTop: 8, height: ROW * team.length }}>
        {mine ? (
          team.map((x, i) => (
            <Animated.View key={x.name} entering={FadeInDown.delay(i * 40).duration(260).easing(ease)} style={{ height: ROW, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
              <Image source={x.face} style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.line }} />
              <View style={{ flex: 1 }}>
                <T size={15} weight="medium" numberOfLines={1}>
                  {x.name}
                </T>
                <T size={13} tone="soft" numberOfLines={1}>
                  {sub?.(x) ?? x.job}
                </T>
              </View>
              {right?.(x) ?? (
                <T size={15} weight="medium">
                  {dollars(x.pay)}
                </T>
              )}
            </Animated.View>
          ))
        ) : (
          <RibGlass
            width={width}
            height={ROW * team.length}
            size={22}
            delay={0}
            shapes={team.flatMap((_, i) => [
              { text: '000000', x: 14, y: ROW * i + ROW / 2 + 8 },
              { text: '$0,000', x: 'end' as const, y: ROW * i + ROW / 2 + 8 },
            ])}
          />
        )}
      </View>
      {mine && !note ? null : (
        <T size={13} tone="soft" style={{ marginTop: 14 }}>
          {mine ? note : 'No names, no amounts, and nothing that says who paid.'}
        </T>
      )}
    </View>
  );
}
