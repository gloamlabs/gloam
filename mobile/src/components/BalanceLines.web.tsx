import { View } from 'react-native';
import Animated, { useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

import { usePalette } from '@/theme';

export const HERO_H = 184;

/** The browser preview's stand-in: the same lines and a plain pane. The ribbed glass is drawn on the phone only. */
export function BalanceLines({ width, height = HERO_H, heights, closed, lit, ways }: { width: number; height?: number; heights: readonly number[]; closed: SharedValue<number>; lit?: readonly [number, number]; ways?: readonly number[]; figures?: boolean }) {
  const [from, to] = lit ?? [heights.length - 1, heights.length - 1];
  const p = usePalette();
  const lines = useAnimatedStyle(() => ({ opacity: 1 - closed.value }));
  const pane = useAnimatedStyle(() => ({ opacity: closed.value }));
  return (
    <View pointerEvents="none" style={{ width, height }}>
      <Animated.View style={[{ position: 'absolute', left: 0, right: 0, bottom: 0, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }, lines]}>
        {heights.map((h, i) => (
          <View key={i} style={{ width: 2, height: h, borderRadius: 1, backgroundColor: ways?.[i] ? (ways[i]! > 0 ? p.up : p.danger) : i >= from && i <= to ? p.ink : p.bar }} />
        ))}
      </Animated.View>
      <Animated.View style={[{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, borderRadius: 28, backgroundColor: p.sealSoft }, pane]} />
    </View>
  );
}
