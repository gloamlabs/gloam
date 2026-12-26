import { useEffect, useRef, type ReactNode } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
import Animated, { Easing, FadeIn, FadeOut, interpolate, ReduceMotion, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { Mark } from '@/components/Mark';
import { HAS_PANE, Pane } from '@/components/Pane';
import { fill, LIFT_MS } from '@/components/ribs';
import { MARGIN, usePalette, useTheme } from '@/theme';

/**
 * The glass over the whole app, with the mark in front of it. The splash is a picture
 * of it, so opening the app is one thing: glass, then the glass lifts.
 *
 * While it is shut a solid colour stands behind the glass, so nothing of the app can
 * show even in a frame the glass hasn't been drawn in. `lift` takes it off, and
 * `onGone` says when; asking for it back mid-way shuts it at once. `brief` is for a
 * glance away (the app switcher, a call banner): the same lift, out of the way sooner.
 */
export function GlassCover({ lift, brief, label, onGone, children }: { lift: boolean; brief?: boolean; label?: string; onGone: () => void; children?: ReactNode }) {
  const p = usePalette();
  const night = useTheme().scheme === 'dark';
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const at = fill(width, height);
  const closed = useSharedValue(1);
  // With Reduce Motion on, or where there is no glass, the whole cover fades instead.
  const fades = useReducedMotion() || !HAS_PANE;
  const seen = useSharedValue(1);
  const gone = useRef(onGone);
  useEffect(() => {
    gone.current = onGone;
  });

  useEffect(() => {
    if (!lift) {
      closed.set(1);
      seen.set(1);
      return;
    }
    const over = () => gone.current();
    const end = (done?: boolean) => {
      'worklet';
      if (done) scheduleOnRN(over);
    };
    // The ribs do their own easing, each in its turn, so the hand that drives them moves evenly.
    if (fades) seen.set(withTiming(0, { duration: 240, reduceMotion: ReduceMotion.Never }, end));
    else closed.set(withTiming(0, { duration: brief ? LIFT_MS * 0.55 : LIFT_MS, easing: Easing.linear }, end));
  }, [lift, brief, fades, closed, seen]);

  const cover = useAnimatedStyle(() => ({ opacity: seen.value }));
  const front = useAnimatedStyle(() => {
    const t = interpolate(closed.value, [0.72, 1], [0, 1], 'clamp');
    return { opacity: t, transform: [{ scale: 0.94 + 0.06 * t }] };
  });

  return (
    <Animated.View
      pointerEvents={lift ? 'none' : 'auto'}
      accessibilityViewIsModal={!lift}
      style={[StyleSheet.absoluteFill, { overflow: 'hidden' }, cover]}>
      {!lift || fades ? <View style={[StyleSheet.absoluteFill, { backgroundColor: night ? '#1D3D2C' : '#DDEEE4' }]} /> : null}
      <View style={{ position: 'absolute', left: at.left, top: at.top }}>
        <Pane width={at.width} height={at.height} closed={closed} />
      </View>
      <Animated.View
        accessible={!!label}
        accessibilityRole="header"
        accessibilityLabel={label}
        style={[{ position: 'absolute', left: (width - at.mark) / 2, top: (height - at.mark) / 2 }, front]}>
        <Mark size={at.mark} ink={p.ink} paper={p.bg} />
      </Animated.View>
      {children && !lift ? (
        <Animated.View entering={FadeIn.delay(360).duration(260)} exiting={FadeOut.duration(140)} style={{ position: 'absolute', left: MARGIN, right: MARGIN, bottom: Math.max(insets.bottom + 10, 20) }}>
          {children}
        </Animated.View>
      ) : null}
    </Animated.View>
  );
}
