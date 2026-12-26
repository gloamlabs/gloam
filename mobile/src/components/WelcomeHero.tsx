import { useEffect, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';
import Animated, { Easing, FadeIn, FadeOut, interpolate, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';

import { Amount, fitAmount, HERO } from '@/components/Amount';
import { BalanceLines, HERO_H } from '@/components/BalanceLines';
import { CLOSE_MS, LIFT_MS } from '@/components/ribs';
import { T } from '@/components/T';
import { MARGIN } from '@/theme';

/** A month that goes up, for the picture only. */
const MONTH = [18, 18, 26, 26, 25, 24, 41, 41, 40, 38, 38, 36, 35, 35, 47, 47, 46, 44, 44, 58, 58, 57, 55, 54, 54, 52, 52, 69, 69, 68, 66, 66, 65, 78, 77, 84];
const AMOUNT = 3613.62;
/** How long each side is held. The first look waits for the splash's glass to be off the screen. */
const LOOK = 2600;
const HOLD = 3000;

/**
 * What Gloam does, shown rather than said: an amount you can read, then the glass
 * everyone else gets. It turns over on its own; with Reduce Motion on it stays shut.
 */
export function WelcomeHero() {
  const { width: screen, fontScale } = useWindowDimensions();
  const width = screen - MARGIN * 2;
  const still = useReducedMotion();
  const [turned, setTurned] = useState(false);
  const shut = still || turned;
  const closed = useSharedValue(shut ? 1 : 0);
  useEffect(() => {
    closed.set(withTiming(shut ? 1 : 0, { duration: shut ? CLOSE_MS : LIFT_MS, easing: Easing.linear }));
    if (still) return;
    const t = setTimeout(() => setTurned(!shut), shut ? HOLD : LOOK);
    return () => clearTimeout(t);
  }, [shut, still, closed]);
  const number = useAnimatedStyle(() => ({ opacity: interpolate(closed.value, [0.45, 0.8], [1, 0], 'clamp') }));

  return (
    <View accessible accessibilityRole="image" accessibilityLabel="You see your balance. Everyone else sees glass.">
      <View style={{ minHeight: 18 }}>
        <Animated.View key={shut ? 'them' : 'you'} entering={FadeIn.delay(160).duration(260)} exiting={FadeOut.duration(140)} style={{ position: 'absolute', left: 0, right: 0 }}>
          <T size={13} weight="medium" tone="soft" numberOfLines={1}>
            {shut ? 'What everyone else sees' : 'What you see'}
          </T>
        </Animated.View>
      </View>
      <View style={{ height: HERO_H, marginTop: 6 }}>
        <Animated.View style={[{ position: 'absolute', left: -2, right: 0, top: 4, minHeight: 52, justifyContent: 'center' }, number]}>
          <Amount value={AMOUNT} size={fitAmount(AMOUNT, width, HERO, fontScale)} />
        </Animated.View>
        <BalanceLines width={width} heights={MONTH} closed={closed} />
      </View>
    </View>
  );
}
