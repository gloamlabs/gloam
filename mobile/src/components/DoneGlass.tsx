import * as Haptics from 'expo-haptics';
import { useEffect, type ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';
import Animated, { useReducedMotion, useSharedValue, useAnimatedStyle, withDelay, withSpring, withTiming } from 'react-native-reanimated';

import { RibGlass } from '@/components/RibGlass';
import { MARGIN } from '@/theme';

/** How tall the pane is on this screen: most of it, with room for the amount and the buttons under it. */
export const paneOn = (screen: number) => Math.round(Math.min(420, Math.max(220, screen * 0.43)));

/**
 * The end of a payment: the glass closes, and who it was for comes to rest in front of it.
 * `landed` gives the success tap, once, as they settle: only for money the network has taken.
 */
export function DoneGlass({ children, landed, height }: { children: ReactNode; landed?: boolean; height?: number }) {
  const { width, height: screen } = useWindowDimensions();
  const still = useReducedMotion();
  const at = useSharedValue(still ? 1 : 0);
  const shown = useSharedValue(still ? 1 : 0);
  useEffect(() => {
    at.set(withDelay(420, withSpring(1, { damping: 15, stiffness: 190, mass: 0.9 })));
    shown.set(withDelay(420, withTiming(1, { duration: 200 })));
    if (!landed) return;
    const t = setTimeout(() => void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success), 560);
    return () => clearTimeout(t);
    // Plays once, as the page opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const settle = useAnimatedStyle(() => ({ opacity: shown.value, transform: [{ translateY: 22 * (1 - at.value) }, { scale: 0.86 + 0.14 * at.value }] }));
  const h = height ?? paneOn(screen);
  return (
    <View style={{ height: h, marginTop: 4 }}>
      <RibGlass width={width - MARGIN * 2} height={h} corner={28} delay={80} />
      <Animated.View style={[{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }, settle]}>{children}</Animated.View>
    </View>
  );
}
