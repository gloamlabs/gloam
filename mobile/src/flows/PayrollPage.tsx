import { Image } from 'expo-image';
import { useState } from 'react';
import { useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';

import { Amount } from '@/components/Amount';
import { Button } from '@/components/Button';
import { RibGlass } from '@/components/RibGlass';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { WordTabs } from '@/components/WordTabs';
import { avatars } from '@/data/avatars';
import { usd } from '@/data/mock';
import { openPage } from '@/links/page';
import { ease, MARGIN, usePalette } from '@/theme';

/** A made-up team, said to be one on the page. The faces are the app's own drawings. */
const TEAM = [
  { face: avatars.yomi, name: 'Yomi', job: 'Design', pay: 1400 },
  { face: avatars.robin, name: 'Robin', job: 'Engineering', pay: 1800 },
  { face: avatars.kris, name: 'Kris', job: 'Support', pay: 900 },
  { face: avatars.romeo, name: 'Romeo', job: 'Growth', pay: 1100 },
];
const TOTAL = TEAM.reduce((t, x) => t + x.pay, 0);
const ROW = 64;

const VIEWS = [
  { value: 'you', label: 'You see' },
  { value: 'others', label: 'Others see' },
] as const;

/**
 * Payroll, from both sides: the list you see, and the glass everyone else does. Runs are made
 * on gloam.trade for now, so the button goes there; this page shows how one looks.
 */
export function PayrollPage({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const width = useWindowDimensions().width - MARGIN * 2;
  const [view, setView] = useState<'you' | 'others'>('you');
  const mine = view === 'you';
  return (
    <Tray
      page
      title="Payroll"
      stepKey="payroll"
      onClose={onClose}
      footer={
        <View style={{ gap: 14 }}>
          <T size={13} tone="soft" style={{ textAlign: 'center' }}>
            An example team. For now, payroll runs on gloam.trade.
          </T>
          <Button label="Open payroll" large external onPress={() => void openPage('https://www.gloam.trade/app/payroll')} />
        </View>
      }>
      <View style={{ paddingTop: 18 }}>
        <T size={13} weight="medium" tone="soft">
          Friday, 4 people
        </T>
        <View style={{ height: 54, justifyContent: 'center', marginTop: 4, marginLeft: mine ? -2 : 0 }}>
          {mine ? (
            <Amount value={TOTAL} size={42} />
          ) : (
            <Animated.View entering={FadeIn.duration(260)}>
              <T size={42} weight="medium" tight tnum={false}>
                4 payments
              </T>
            </Animated.View>
          )}
        </View>
        <View style={{ marginTop: 6 }}>
          <WordTabs options={VIEWS} value={view} onChange={setView} />
        </View>
        <View style={{ marginTop: 8, height: ROW * TEAM.length }}>
          {mine ? (
            TEAM.map((x, i) => (
              <Animated.View key={x.name} entering={FadeInDown.delay(i * 40).duration(260).easing(ease)} style={{ height: ROW, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                <Image source={x.face} style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.line }} />
                <View style={{ flex: 1 }}>
                  <T size={15} weight="medium">
                    {x.name}
                  </T>
                  <T size={13} tone="soft">
                    {x.job}
                  </T>
                </View>
                <T size={15} weight="medium">
                  {`$${usd(x.pay).whole}.${usd(x.pay).cents}`}
                </T>
              </Animated.View>
            ))
          ) : (
            <RibGlass
              width={width}
              height={ROW * TEAM.length}
              size={22}
              delay={0}
              shapes={TEAM.flatMap((_, i) => [
                { text: '000000', x: 14, y: ROW * i + ROW / 2 + 8 },
                { text: '$0,000', x: 'end' as const, y: ROW * i + ROW / 2 + 8 },
              ])}
            />
          )}
        </View>
        <T size={13} tone="soft" style={{ marginTop: 14 }}>
          {mine ? 'Paid in one go, each person privately. Someone else can approve it first.' : 'No names, no amounts, and nothing that says who paid.'}
        </T>
      </View>
    </Tray>
  );
}
