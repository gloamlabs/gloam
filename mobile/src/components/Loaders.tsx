import { useEffect, useState } from 'react';
import { View, type DimensionValue, type ViewStyle } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming } from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { T } from '@/components/T';
import { Ribs, useWave, WaveTrack } from '@/components/Wave';
import { usePalette } from '@/theme';

/**
 * Loaders, picked by how long the wait is:
 *  - under half a second: nothing;
 *  - a screen's first read (balance, activity): Skeleton shapes where the content will sit, no words;
 *  - a few seconds (a proof, a sign-in, a backup): Waiting, five of the app's lines waving beside one
 *    short line; where a button or a slider was, WavePill: the slider's shape and lines, waving;
 *  - minutes (money crossing chains): OnItsWay, the lines filling a stage at a time, with an Elapsed clock.
 */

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

export const PILL_H = 56;
export const PILL_KNOB = 48;

/**
 * Work happening where a button or a slider stood: the slider's own shape and its
 * own lines either side of the words, with a wave running through them. Same size
 * as the slider and the buttons, so nothing jumps.
 */
export function WavePill({ label }: { label: string }) {
  const p = usePalette();
  const t = useWave();
  return (
    <View
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={label}
      accessibilityState={{ busy: true }}
      style={{ height: PILL_H, borderRadius: PILL_H / 2, backgroundColor: p.surface, flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 24 }}>
      <WaveTrack t={t} from={0} to={0.32} />
      <T size={15} weight="medium" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} announce style={{ flexShrink: 1 }}>
        {label}
      </T>
      <WaveTrack t={t} from={0.68} to={1} />
    </View>
  );
}

/**
 * The wait: what is happening in one short line, five lines waving beside it. Past `slowAfter` it says
 * the wait is long, so nothing looks stuck, and offers `action` (a way out) when there is one.
 * `inline` is the small form that stands where a button or a slider was: the WavePill.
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
  const p = usePalette();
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
        <WavePill label={label} />
        {slow ? (
          <T size={13} tone="faint" style={{ textAlign: 'center' }} announce>
            {slowNote}
          </T>
        ) : null}
      </View>
    );
  }
  return (
    <View style={{ paddingTop: 6, paddingBottom: 14, gap: 12 }}>
      <View accessibilityRole="progressbar" accessibilityState={{ busy: true }} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <Ribs size={22} color={p.text} />
        <T size={17} weight="medium" announce style={{ flex: 1 }}>
          {label}
        </T>
      </View>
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

/** Time since a wait began, ticking once a second, so a long wait never looks stuck. */
export function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  const s = Math.max(0, Math.floor((now - since) / 1000));
  const h = Math.floor(s / 3600);
  return (
    <T size={14} tone="soft">
      {h ? `${h} h ${Math.floor((s % 3600) / 60)} min` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`}
    </T>
  );
}
