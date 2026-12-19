import * as Haptics from 'expo-haptics';
import { useEffect, useMemo, useState } from 'react';
import { PanResponder, View } from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  interpolate,
  interpolateColor,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';

import { Icon } from '@/components/Icon';
import { T } from '@/components/T';
import { motion, usePalette } from '@/theme';

const H = 56;
const KNOB = 48;
const PAD = (H - KNOB) / 2;
const SWEEP = 140;
const SEALING = 'Sealing on your phone';

/** The seal in the knob while the proof is made: one green arc turning, small enough to sit where the arrow goes. */
function KnobSeal({ color }: { color: string }) {
  const turn = useSharedValue(0);
  const still = useReducedMotion();
  useEffect(() => {
    if (still) return;
    turn.set(withRepeat(withTiming(360, { duration: 1100, easing: Easing.linear }), -1));
  }, [still, turn]);
  const spin = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value}deg` }] }));
  const r = 9;
  return (
    <Animated.View style={[{ width: 22, height: 22 }, spin]}>
      <Svg width={22} height={22}>
        <Circle cx={11} cy={11} r={r} stroke={color} strokeOpacity={0.25} strokeWidth={2.5} fill="none" />
        <Circle cx={11} cy={11} r={r} stroke={color} strokeWidth={2.5} fill="none" strokeDasharray={`${r * 1.9} ${r * 4.4}`} strokeLinecap="round" />
      </Svg>
    </Animated.View>
  );
}

/** "Slide to send" is an instruction for fingers; a screen reader names the action itself: "Send". */
function spoken(label: string) {
  const action = label.replace(/^slide to /i, '');
  return action.charAt(0).toUpperCase() + action.slice(1);
}

/**
 * Slide to confirm. The knob follows the finger and ink fills the track behind
 * it; past the end it locks with a success tap. Let go early and it springs
 * back. Harder to trigger by accident than a tap, and it gives a beat to look
 * at the amount once more.
 *
 * `sealing`: the payment's proof is still being made on the phone. The slider
 * is already there but locked: a seal turns in the knob and a soft light
 * sweeps the track. When the proof is ready the knob fills, the arrow springs
 * in with a light tap, and it slides.
 *
 * `working`: what is happening after the slide ("Sending privately"). The knob
 * stays at the end with the seal turning in it, the words in the filled track,
 * instead of a separate loader taking the slider's place.
 */
export function SlideToConfirm({ label, onDone, sealing = false, working }: { label: string; onDone: () => void; sealing?: boolean; working?: string }) {
  const p = usePalette();
  const still = useReducedMotion();
  const x = useSharedValue(0);
  const shake = useSharedValue(0);
  const [w, setW] = useState(0);
  const max = Math.max(1, w - KNOB - PAD * 2);
  // Shared values, not refs: read inside the pan callbacks without touching render.
  const done = useSharedValue(false);
  const crossed = useSharedValue(false);
  const locked = useSharedValue(sealing);
  // 0 while sealing, 1 once it can slide.
  const ready = useSharedValue(sealing ? 0 : 1);
  const sweep = useSharedValue(0);
  useEffect(() => {
    locked.set(sealing);
    if (sealing) {
      ready.set(0);
      if (!still) sweep.set(withRepeat(withTiming(1, { duration: 1500, easing: Easing.inOut(Easing.quad) }), -1));
      return;
    }
    sweep.set(0);
    if (ready.get() < 1) {
      ready.set(still ? 1 : withSpring(1, { damping: 14, stiffness: 180 }));
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    }
  }, [sealing, still, locked, ready, sweep]);

  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => !done.get() && !locked.get(),
        onMoveShouldSetPanResponder: () => !done.get() && !locked.get(),
        onPanResponderGrant: () => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
          crossed.set(false);
        },
        onPanResponderMove: (_, g) => {
          const v = Math.min(max, Math.max(0, g.dx));
          x.set(v);
          const past = v > max * 0.9;
          if (past !== crossed.get()) {
            crossed.set(past);
            Haptics.selectionAsync();
          }
        },
        onPanResponderRelease: (_, g) => {
          if (g.dx > max * 0.9) {
            done.set(true);
            x.set(withTiming(max, motion));
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            setTimeout(onDone, 180);
          } else {
            x.set(withTiming(0, motion));
            if (g.dx > 12) shake.set(withSequence(withTiming(-5, { duration: 50 }), withTiming(5, { duration: 50 }), withTiming(0, { duration: 50 })));
          }
        },
        onPanResponderTerminate: () => {
          x.set(withTiming(0, motion));
        },
      }),
    [max, onDone, x, shake, done, crossed, locked],
  );

  const knob = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value + shake.value }],
    backgroundColor: interpolateColor(ready.value, [0, 1], [p.bg, p.ink]),
  }));
  const fill = useAnimatedStyle(() => ({ width: x.value + KNOB + PAD, opacity: ready.value }));
  // One label at a time: "Sealing" is gone before "Slide to send" comes in.
  const text = useAnimatedStyle(() => ({ opacity: interpolate(x.value, [0, max * 0.5], [1, 0], 'clamp') * interpolate(ready.value, [0.5, 1], [0, 1], 'clamp') }));
  const waitText = useAnimatedStyle(() => ({ opacity: interpolate(ready.value, [0, 0.45], [1, 0], 'clamp') }));
  const light = useAnimatedStyle(() => ({
    opacity: (1 - ready.value) * 0.9,
    transform: [{ translateX: interpolate(sweep.value, [0, 1], [-SWEEP, w]) }],
  }));
  const arrow = useAnimatedStyle(() => ({ opacity: ready.value, transform: [{ scale: 0.6 + 0.4 * ready.value }] }));
  const seal = useAnimatedStyle(() => ({ opacity: 1 - ready.value }));

  return (
    <View
      onLayout={(e) => setW(e.nativeEvent.layout.width)}
      // A screen reader can't slide: it hears the action as a button ("Send, double-tap to confirm"),
      // and the double-tap is the deliberate second step the slide gives everyone else.
      accessible
      accessibilityRole="button"
      accessibilityLabel={working ?? (sealing ? SEALING : spoken(label))}
      accessibilityHint={sealing || working ? undefined : 'Double-tap to confirm'}
      accessibilityState={{ busy: sealing || !!working, disabled: sealing || !!working }}
      accessibilityActions={[{ name: 'activate' }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName !== 'activate' || done.get() || locked.get()) return;
        done.set(true);
        x.set(withTiming(max, motion));
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        onDone();
      }}
      style={{ height: H, borderRadius: H / 2, backgroundColor: p.surface, justifyContent: 'center', overflow: 'hidden' }}>
      <Animated.View pointerEvents="none" style={[{ position: 'absolute', top: 0, bottom: 0, left: 0, width: SWEEP, borderRadius: H / 2, backgroundColor: p.sealSoft }, light]} />
      <Animated.View style={[{ position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: H / 2, backgroundColor: p.sealSoft }, fill]} />
      <Animated.View style={[{ position: 'absolute', left: 0, right: 0, alignItems: 'center' }, waitText]} pointerEvents="none">
        <T size={16} weight="medium" tone="faint">
          {SEALING}
        </T>
      </Animated.View>
      <Animated.View style={[{ position: 'absolute', left: 0, right: 0, alignItems: 'center' }, text]} pointerEvents="none">
        <T size={16} weight="medium" tone="soft">
          {label}
        </T>
      </Animated.View>
      {working ? (
        <Animated.View entering={FadeIn.duration(220)} style={{ position: 'absolute', left: 0, right: KNOB + PAD * 2, alignItems: 'center' }} pointerEvents="none">
          <T size={16} weight="medium" tone="soft">
            {working}
          </T>
        </Animated.View>
      ) : null}
      <Animated.View
        {...responder.panHandlers}
        style={[
          {
            position: 'absolute',
            left: PAD,
            width: KNOB,
            height: KNOB,
            borderRadius: KNOB / 2,
            alignItems: 'center',
            justifyContent: 'center',
          },
          knob,
        ]}>
        <Animated.View style={[{ position: 'absolute' }, seal]}>
          <KnobSeal color={p.seal} />
        </Animated.View>
        {working ? (
          <Animated.View entering={FadeIn.duration(220)}>
            <KnobSeal color={p.onInk} />
          </Animated.View>
        ) : (
          <Animated.View style={arrow}>
            <Icon name="chevron" size={20} color={p.onInk} />
          </Animated.View>
        )}
      </Animated.View>
    </View>
  );
}
