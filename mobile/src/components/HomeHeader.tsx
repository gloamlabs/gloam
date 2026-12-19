import { useEffect, useState } from 'react';
import Animated, { interpolate, useAnimatedReaction, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';
import { scheduleOnRN } from 'react-native-worklets';

import { Amount, spokenAmount } from '@/components/Amount';
import { GlassFill, useLiquidGlass } from '@/components/Glass';
import { Press } from '@/components/Press';
import { motion, usePalette } from '@/theme';

/** How far Home scrolls before the big balance is out of sight. */
const PAST = 150;
const H = 40;

/**
 * Home's top once you scroll: a fade under the clock so rows never run into it
 * and, once the balance has gone, a small glass pill with the balance that
 * takes you back up. Glass slides in rather than fading (it does not draw below
 * full opacity); the solid fallback fades.
 */
export function HomeHeader({ y, value, sealed, onTop }: { y: SharedValue<number>; value: number | null; sealed: boolean; onTop: () => void }) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const glass = useLiquidGlass();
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

  const fade = useAnimatedStyle(() => ({ opacity: interpolate(y.value, [0, 48], [0, 1], 'clamp') }));
  const away = insets.top + H + 12;
  const pill = useAnimatedStyle(() =>
    glass ? { opacity: 1, transform: [{ translateY: (1 - shown.value) * -away }] } : { opacity: shown.value, transform: [{ translateY: (1 - shown.value) * -12 }] },
  );

  return (
    <>
      <Animated.View pointerEvents="none" style={[{ position: 'absolute', top: 0, left: 0, right: 0, height: insets.top + 30 }, fade]}>
        <Svg width="100%" height="100%">
          <Defs>
            <LinearGradient id="top" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={p.bg} stopOpacity={1} />
              <Stop offset="0.6" stopColor={p.bg} stopOpacity={0.9} />
              <Stop offset="1" stopColor={p.bg} stopOpacity={0} />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#top)" />
        </Svg>
      </Animated.View>
      {value !== null ? (
        <Animated.View pointerEvents={up ? 'box-none' : 'none'} style={[{ position: 'absolute', top: insets.top + 2, left: 0, right: 0, alignItems: 'center' }, pill]}>
          <Press
            haptic="select"
            scaleTo={0.96}
            onPress={onTop}
            accessibilityLabel={`Private balance, ${spokenAmount(value, sealed)}`}
            accessibilityHint="Back to the top"
            style={[
              { height: H, paddingHorizontal: 18, borderRadius: H / 2, overflow: 'hidden', justifyContent: 'center' },
              glass ? null : { borderWidth: 1, borderColor: p.line, shadowColor: '#000', shadowOpacity: 0.08, shadowRadius: 14, shadowOffset: { width: 0, height: 4 } },
            ]}>
            <GlassFill radius={H / 2} interactive />
            <Amount value={value} size={17} sealed={sealed} />
          </Press>
        </Animated.View>
      ) : null}
    </>
  );
}
