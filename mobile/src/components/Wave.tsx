import { useEffect, useState } from 'react';
import { View } from 'react-native';
import Animated, { cancelAnimation, Easing, interpolateColor, useAnimatedStyle, useReducedMotion, useSharedValue, withRepeat, withTiming, type SharedValue } from 'react-native-reanimated';

import { usePalette } from '@/theme';

/**
 * Waiting, drawn with the app's own thin lines: a wave runs along them, each line standing up and
 * turning to ink as it passes. The lines the slider, the balance and the paydays are made of, so a
 * wait never brings in a shape from somewhere else. With Reduce Motion on they stand still.
 */
export function useWave(running = true, period = 1500): SharedValue<number> {
  const still = useReducedMotion();
  const t = useSharedValue(0);
  useEffect(() => {
    if (!running || still) return;
    t.set(0);
    t.set(withRepeat(withTiming(1, { duration: period, easing: Easing.linear }), -1));
    return () => cancelAnimation(t);
  }, [running, still, period, t]);
  return t;
}

const REST = 0.46;

/** One line. `at`: where it stands along the wave, 0 to 1. */
function WaveLine({ t, at, height, width, on, off }: { t: SharedValue<number>; at: number; height: number; width: number; on: string; off: string }) {
  const style = useAnimatedStyle(() => {
    // How far the wave's top is from this line, the short way round.
    const d = Math.abs(((t.value - at + 1.5) % 1) - 0.5);
    const up = d < 0.24 ? (1 + Math.cos((d / 0.24) * Math.PI)) / 2 : 0;
    return { transform: [{ scaleY: REST + (1 - REST) * up }], backgroundColor: interpolateColor(up, [0, 1], [off, on]) };
  });
  return <Animated.View style={[{ width, height, borderRadius: width / 2 }, style]} />;
}

/** The slider's lines either side of its words, with the wave running through. `from` and `to`: which stretch of the wave this side shows. */
export function WaveTrack({ t, from, to, height = 18 }: { t: SharedValue<number>; from: number; to: number; height?: number }) {
  const p = usePalette();
  const [w, setW] = useState(0);
  const n = Math.floor(w / 9);
  return (
    <View onLayout={(e) => setW(e.nativeEvent.layout.width)} style={{ flex: 1, height, flexDirection: 'row', justifyContent: 'space-between' }}>
      {Array.from({ length: n }, (_, i) => (
        <WaveLine key={i} t={t} at={from + ((to - from) * i) / Math.max(1, n - 1)} height={height} width={2} on={p.ink} off={p.bar} />
      ))}
    </View>
  );
}

/** Five lines, small enough for a button, a field or the slider's knob. */
export function Ribs({ size = 20, color, period = 1100 }: { size?: number; color: string; period?: number }) {
  const t = useWave(true, period);
  const width = size >= 18 ? 2 : 1.5;
  return (
    <View pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width: size, height: size, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      {[0, 1, 2, 3, 4].map((i) => (
        <WaveLine key={i} t={t} at={0.2 + i * 0.13} height={size} width={width} on={color} off={`${color}66`} />
      ))}
    </View>
  );
}
