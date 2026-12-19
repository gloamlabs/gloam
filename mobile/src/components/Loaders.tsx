import { useEffect, useState } from 'react';
import { View, type DimensionValue, type ViewStyle } from 'react-native';
import Animated, { Easing, interpolate, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming, type SharedValue } from 'react-native-reanimated';
import Svg, { Circle } from 'react-native-svg';

import { Button } from '@/components/Button';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

/**
 * Loaders, picked by how long the wait is:
 *  - under half a second: nothing;
 *  - a screen's first read (balance, activity): Skeleton shapes where the content will sit, no words;
 *  - a few seconds (a proof, a sign-in, a backup): Waiting, one short line over a running line;
 *    where a button or a slider was, SealPill: the slider's shape, a seal turning in the knob;
 *  - minutes (money crossing chains): Orbit with an Elapsed clock.
 * DotMatrix stays for the welcome screen, where it is the picture, not a wait.
 */

function MatrixDot({ t, i, j, n, size, on, off }: { t: SharedValue<number>; i: number; j: number; n: number; size: number; on: string; off: string }) {
  const c = (n - 1) / 2;
  const d = Math.hypot(i - c, j - c) / Math.hypot(c, c); // 0 at centre, 1 at the corners
  const s = useAnimatedStyle(() => {
    const phase = (t.value - d * 0.55 + 1) % 1;
    const lit = phase < 0.28 ? Math.sin((phase / 0.28) * Math.PI) : 0;
    return { opacity: 0.18 + lit * 0.82, transform: [{ scale: 0.7 + lit * 0.35 }], backgroundColor: lit > 0.5 ? on : off };
  });
  return <Animated.View style={[{ width: size, height: size, borderRadius: size }, s]} />;
}

/** A quiet block that breathes where content is about to appear: the shape of what loads, no words. Still with Reduce Motion on. */
export function Skeleton({ width, height, radius = 8, style }: { width: DimensionValue; height: number; radius?: number; style?: ViewStyle }) {
  const p = usePalette();
  const still = useReducedMotion();
  const o = useSharedValue(1);
  useEffect(() => {
    if (!still) o.set(withRepeat(withTiming(0.45, { duration: 900, easing: Easing.inOut(Easing.quad) }), -1, true));
  }, [o, still]);
  const breathe = useAnimatedStyle(() => ({ opacity: o.value }));
  return <Animated.View accessible={false} style={[{ width, height, borderRadius: radius, backgroundColor: p.surface }, breathe, style]} />;
}

/** Activity rows standing in while activity loads: the row's circle, two lines and the amount. */
export function SkeletonRows({ count = 3 }: { count?: number }) {
  return (
    <View accessible accessibilityLabel="Loading activity" accessibilityRole="progressbar">
      {Array.from({ length: count }).map((_, i) => (
        <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 16, paddingVertical: 13 }}>
          <Skeleton width={44} height={44} radius={22} />
          <View style={{ flex: 1, gap: 8 }}>
            <Skeleton width={i === 1 ? '42%' : '55%'} height={13} radius={6} />
            <Skeleton width={i === 2 ? '24%' : '32%'} height={11} radius={6} />
          </View>
          <Skeleton width={52} height={13} radius={6} />
        </View>
      ))}
    </View>
  );
}

/** The seal: one green arc turning, small enough to sit in a slider's knob. Still with Reduce Motion on. */
export function KnobSeal({ color }: { color: string }) {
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

export const PILL_H = 56;
export const PILL_KNOB = 48;
const PILL_PAD = (PILL_H - PILL_KNOB) / 2;
const SWEEP = 140;

/**
 * Work happening where a button or a slider stood: the slider's own shape, the
 * seal turning in its knob, the words in the track and a soft light sweeping
 * across. Same size as the slider and the buttons, so nothing jumps.
 */
export function SealPill({ label }: { label: string }) {
  const p = usePalette();
  const still = useReducedMotion();
  const [w, setW] = useState(0);
  const sweep = useSharedValue(0);
  useEffect(() => {
    if (!still) sweep.set(withRepeat(withTiming(1, { duration: 1500, easing: Easing.inOut(Easing.quad) }), -1));
  }, [still, sweep]);
  const light = useAnimatedStyle(() => ({ transform: [{ translateX: interpolate(sweep.value, [0, 1], [-SWEEP, w]) }] }));
  return (
    <View
      onLayout={(e) => setW(e.nativeEvent.layout.width)}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
      style={{ height: PILL_H, borderRadius: PILL_H / 2, backgroundColor: p.surface, justifyContent: 'center', overflow: 'hidden' }}>
      {w && !still ? (
        <Animated.View pointerEvents="none" style={[{ position: 'absolute', top: 0, bottom: 0, left: 0, width: SWEEP, borderRadius: PILL_H / 2, backgroundColor: p.sealSoft, opacity: 0.9 }, light]} />
      ) : null}
      <View pointerEvents="none" style={{ position: 'absolute', left: PILL_KNOB + PILL_PAD * 2, right: PILL_PAD * 4, alignItems: 'center' }}>
        <T size={16} weight="medium" tone="soft" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} announce>
          {label}
        </T>
      </View>
      <View style={{ position: 'absolute', left: PILL_PAD, width: PILL_KNOB, height: PILL_KNOB, borderRadius: PILL_KNOB / 2, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
        <KnobSeal color={p.seal} />
      </View>
    </View>
  );
}

/** A hairline with a short segment running along it. With Reduce Motion on, the segment rests in the middle and breathes. */
export function LineLoader({ style }: { style?: ViewStyle }) {
  const p = usePalette();
  const still = useReducedMotion();
  const [w, setW] = useState(0);
  const t = useSharedValue(0);
  useEffect(() => {
    t.set(
      still
        ? withRepeat(withTiming(1, { duration: 900, easing: Easing.inOut(Easing.quad) }), -1, true)
        : withRepeat(withTiming(1, { duration: 1500, easing: Easing.inOut(Easing.cubic) }), -1),
    );
  }, [t, still]);
  const seg = Math.max(44, w * 0.26);
  const run = useAnimatedStyle(() =>
    still ? { opacity: 0.3 + t.value * 0.7, transform: [{ translateX: (w - seg) / 2 }] } : { opacity: 1, transform: [{ translateX: -seg + t.value * (w + seg) }] },
  );
  return (
    <View
      onLayout={(e) => setW(e.nativeEvent.layout.width)}
      accessibilityRole="progressbar"
      style={[{ height: 2, borderRadius: 1, backgroundColor: p.line, overflow: 'hidden' }, style]}>
      {w ? <Animated.View style={[{ width: seg, height: 2, borderRadius: 1, backgroundColor: p.text }, run]} /> : null}
    </View>
  );
}

/**
 * The wait: what is happening in one short line, over a running line. Past `slowAfter` it says
 * the wait is long, so nothing looks stuck, and offers `action` (a way out) when there is one.
 * `inline` is the small form that stands where a button or a slider was: the SealPill.
 */
export function Waiting({
  label,
  note,
  inline,
  slowAfter = 20_000,
  slowNote = 'Taking longer than usual.',
  action,
}: {
  label: string;
  note?: string;
  inline?: boolean;
  slowAfter?: number;
  slowNote?: string;
  action?: { label: string; onPress: () => void };
}) {
  // Slow counts per step: a new label (the next part of a long job moving along) starts the clock again.
  const [slow, setSlow] = useState(false);
  const [step, setStep] = useState(label);
  if (step !== label) {
    setStep(label);
    setSlow(false);
  }
  useEffect(() => {
    const id = setTimeout(() => setSlow(true), slowAfter);
    return () => clearTimeout(id);
  }, [slowAfter, label]);
  if (inline) {
    return (
      <View style={{ gap: 10 }}>
        <SealPill label={label} />
        {slow ? (
          <T size={13} tone="faint" style={{ textAlign: 'center' }} announce>
            {slowNote}
          </T>
        ) : null}
      </View>
    );
  }
  return (
    <View style={{ paddingTop: 6, paddingBottom: 14, gap: 14 }}>
      <T size={17} weight="medium" announce>
        {label}
      </T>
      <LineLoader />
      {note ? (
        <T size={14} tone="soft">
          {note}
        </T>
      ) : null}
      {slow ? (
        <T size={14} tone="soft" announce>
          {slowNote}
        </T>
      ) : null}
      {slow && action ? <Button label={action.label} kind="secondary" onPress={action.onPress} /> : null}
    </View>
  );
}

/** A 5 x 5 grid of dots with a ripple running out from the centre: Gloam's dots, at work. */
export function DotMatrix({ size = 88, n = 5, tone = 'seal', period = 1300 }: { size?: number; n?: number; tone?: 'seal' | 'ink'; period?: number }) {
  const p = usePalette();
  const N = n;
  const still = useReducedMotion();
  const t = useSharedValue(0);
  useEffect(() => {
    if (!still) t.set(withRepeat(withTiming(1, { duration: period, easing: Easing.linear }), -1));
  }, [t, period, still]);
  const dot = size / (N * 1.9);
  const gap = (size - dot * N) / (N - 1);
  return (
    <View style={{ width: size, height: size, gap }}>
      {Array.from({ length: N }).map((_, i) => (
        <View key={i} style={{ flexDirection: 'row', gap }}>
          {Array.from({ length: N }).map((__, j) => (
            <MatrixDot key={j} t={t} i={i} j={j} n={N} size={dot} on={tone === 'seal' ? p.seal : p.text} off={p.text} />
          ))}
        </View>
      ))}
    </View>
  );
}

/** A thin ring with one dot travelling round it. For waits measured in minutes. */
export function Orbit({ size = 40 }: { size?: number }) {
  const p = usePalette();
  const still = useReducedMotion();
  const r = useSharedValue(0);
  useEffect(() => {
    if (!still) r.set(withRepeat(withTiming(360, { duration: 1600, easing: Easing.inOut(Easing.cubic) }), -1));
  }, [r, still]);
  const spin = useAnimatedStyle(() => ({ transform: [{ rotate: `${r.value}deg` }] }));
  const rad = size / 2 - 3;
  return (
    <View style={{ width: size, height: size }}>
      <Svg width={size} height={size} style={{ position: 'absolute' }}>
        <Circle cx={size / 2} cy={size / 2} r={rad} stroke={p.line} strokeWidth={1.5} fill="none" />
      </Svg>
      <Animated.View style={[{ position: 'absolute', width: size, height: size }, spin]}>
        <View style={{ position: 'absolute', left: size / 2 - 3.5, top: 0, width: 7, height: 7, borderRadius: 4, backgroundColor: p.seal }} />
      </Animated.View>
    </View>
  );
}

/** Time since a wait began, ticking once a second, so a long wait never looks stuck. */
export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  return (
    <T size={14} tone="soft">
      {Math.floor(s / 60)}:{String(s % 60).padStart(2, '0')}
    </T>
  );
}
