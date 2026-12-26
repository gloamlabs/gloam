import { useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { interpolate, useAnimatedReaction, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { Amount, spokenAmount } from '@/components/Amount';
import { EdgeFade } from '@/components/EdgeFade';
import { Press } from '@/components/Press';
import { motion, usePalette } from '@/theme';

/** How far Home scrolls before the big balance is out of sight. */
const PAST = 150;
const H = 44;

/**
 * Home's top once you scroll: the screen's own colour under the clock, so rows never run
 * into it, and, once the big number has gone, the same number small, which takes you back up.
 */
export function HomeHeader({ y, value, sealed, onTop }: { y: SharedValue<number>; value: number | null; sealed: boolean; onTop: () => void }) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const [up, setUp] = useState(false);
  useAnimatedReaction(
    () => y.value > PAST,
    (past, was) => {
      if (past !== was) scheduleOnRN(setUp, past);
    },
  );
  const shown = useSharedValue(0);
  useEffect(() => {
    shown.set(withTiming(up ? 1 : 0, motion));
  }, [up, shown]);

  const cap = useAnimatedStyle(() => ({ opacity: interpolate(y.value, [0, 40], [0, 1], 'clamp') }));
  const line = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ translateY: (1 - shown.value) * 8 }] }));
  const room = useAnimatedStyle(() => ({ height: insets.top + shown.value * H }));

  return (
    <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, { bottom: undefined }]}>
      <Animated.View pointerEvents="none" style={cap}>
        <Animated.View style={[{ backgroundColor: p.bg }, room]} />
        <View style={{ height: 22 }}>
          <EdgeFade height={22} />
        </View>
      </Animated.View>
      {value !== null ? (
        <Animated.View
          pointerEvents={up ? 'box-none' : 'none'}
          accessibilityElementsHidden={!up}
          importantForAccessibility={up ? 'auto' : 'no-hide-descendants'}
          style={[{ position: 'absolute', top: insets.top, left: 0, right: 0, alignItems: 'center' }, line]}>
          <Press
            haptic="select"
            scaleTo={0.96}
            onPress={onTop}
            accessibilityLabel={`Private balance, ${spokenAmount(value, sealed)}`}
            accessibilityHint="Back to the top"
            style={{ height: H, paddingHorizontal: 22, justifyContent: 'center' }}>
            <Amount value={value} size={17} sealed={sealed} />
          </Press>
        </Animated.View>
      ) : null}
    </View>
  );
}
