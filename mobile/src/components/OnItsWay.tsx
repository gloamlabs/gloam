import { Image } from 'expo-image';
import { View } from 'react-native';

import { Lines } from '@/components/Lines';
import { Elapsed } from '@/components/Loaders';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

const LINES = 36;
const FULL = Array.from({ length: LINES }, () => 64);

/**
 * Money crossing over, told by the app's lines: they turn to ink one stage at a time.
 * Nothing moves between stages, so the lines never promise more than is known.
 */
export function OnItsWay({ logo, from, stages, at, since }: { logo: number; from: string; stages: readonly string[]; /** The stage it is in, from 0. */ at: number; since: number }) {
  const p = usePalette();
  const reached = Math.round((LINES * Math.min(at + 0.5, stages.length)) / stages.length);
  return (
    <View style={{ paddingTop: 18 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Image source={logo} style={{ width: 24, height: 24, borderRadius: 7 }} />
        <T size={14} tone="soft" style={{ flex: 1 }}>
          {from}
        </T>
        <Elapsed since={since} />
      </View>
      <T size={28} weight="medium" tight announce style={{ marginTop: 14, minHeight: 68 }}>
        {stages[Math.min(at, stages.length - 1)]}
      </T>
      <View style={{ marginTop: 18 }}>
        <Lines heights={FULL} lit={(i) => i < reached} height={64} />
      </View>
      <View style={{ marginTop: 22 }}>
        {stages.map((s, i) => (
          <View key={s} accessible accessibilityLabel={`${s}, ${i < at ? 'done' : i === at ? 'now' : 'next'}`} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, minHeight: 50, borderTopWidth: i ? 1 : 0, borderTopColor: p.line }}>
            <T size={14} weight={i === at ? 'medium' : 'regular'} tone={i <= at ? undefined : 'soft'}>
              {s}
            </T>
            <T size={14} tone="soft">
              {i < at ? 'Done' : i === at ? 'Now' : ''}
            </T>
          </View>
        ))}
      </View>
    </View>
  );
}
