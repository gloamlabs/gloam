import { useEffect } from 'react';
import { View } from 'react-native';
import Animated, { Easing, interpolateColor, useAnimatedStyle, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';

import { usePalette } from '@/theme';

const grow = Easing.out(Easing.cubic);

function Line({ i, height, lit }: { i: number; height: number; lit: boolean }) {
  const p = usePalette();
  const h = useSharedValue(2);
  const on = useSharedValue(lit ? 1 : 0);
  useEffect(() => {
    h.set(withDelay(i * 9, withTiming(height, { duration: 520, easing: grow })));
  }, [height, i, h]);
  useEffect(() => {
    on.set(withDelay(i * 4, withTiming(lit ? 1 : 0, { duration: 220 })));
  }, [lit, i, on]);
  const style = useAnimatedStyle(() => ({ height: h.value, backgroundColor: interpolateColor(on.value, [0, 1], [p.bar, p.ink]) }));
  return <Animated.View style={[{ width: 2, borderRadius: 1 }, style]} />;
}

/** The app's thin lines, drawing something other than the balance over time: who holds what, what an amount grows to. */
export function Lines({ heights, lit, height }: { heights: readonly number[]; /** Which lines are ink instead of grey. */ lit: (i: number) => boolean; height: number }) {
  return (
    <View pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ height, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }}>
      {heights.map((h, i) => (
        <Line key={i} i={i} height={h} lit={lit(i)} />
      ))}
    </View>
  );
}
