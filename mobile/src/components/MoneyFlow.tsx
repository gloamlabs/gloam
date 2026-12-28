import { useEffect, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';
import Animated, { Easing, interpolateColor, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming, type SharedValue } from 'react-native-reanimated';

import { CoinOn } from '@/components/Picks';
import { T } from '@/components/T';
import { useWave } from '@/components/Wave';
import { usePalette } from '@/theme';

const HEIGHT = 26;
const REST = 0.42;

/** One end of it: the coin, the network it is on, and how much. */
export type FlowEnd = { logo?: number; badge?: number; amount: string; where: string };

/** One line between the two ends. Ink once the money has passed it; a wave runs through the rest while it crosses. */
function Crossed({ i, n, t, passed, moving, on, off }: { i: number; n: number; t: SharedValue<number>; passed: boolean; moving: boolean; on: string; off: string }) {
  const still = useReducedMotion();
  const ink = useSharedValue(0);
  useEffect(() => {
    ink.set(still ? (passed ? 1 : 0) : withDelay(i * 26, withTiming(passed ? 1 : 0, { duration: 320, easing: Easing.out(Easing.cubic) })));
  }, [passed, i, still, ink]);
  const at = n > 1 ? i / (n - 1) : 0;
  const style = useAnimatedStyle(() => {
    const d = Math.abs(((t.value - at + 1.5) % 1) - 0.5);
    const wave = moving && d < 0.2 ? (1 + Math.cos((d / 0.2) * Math.PI)) / 2 : 0;
    const up = Math.max(ink.value, wave);
    return { transform: [{ scaleY: REST + (1 - REST) * up }], backgroundColor: interpolateColor(up, [0, 1], [off, on]) };
  });
  return <Animated.View style={[{ width: 2, height: HEIGHT, borderRadius: 1 }, style]} />;
}

function End({ end, right }: { end: FlowEnd; right?: boolean }) {
  const align = right ? 'right' : 'left';
  return (
    <View style={{ flex: 1, alignItems: right ? 'flex-end' : 'flex-start' }}>
      <T size={15} weight="medium" numberOfLines={1} adjustsFontSizeToFit style={{ textAlign: align }}>
        {end.amount}
      </T>
      <T size={13} tone="soft" numberOfLines={2} style={{ textAlign: align }}>
        {end.where}
      </T>
    </View>
  );
}

/**
 * Money going from one network to another, drawn once and read at a glance:
 * what left, the app's lines between, and what arrives. `state`: a wave runs
 * while it crosses; all ink once it is there; flat when it came back, or when
 * nobody can say.
 */
export function MoneyFlow({ from, to, state, spoken }: { from: FlowEnd; to: FlowEnd; state: 'crossing' | 'there' | 'still'; spoken: string }) {
  const p = usePalette();
  const t = useWave(state === 'crossing', 1700);
  const [w, setW] = useState(0);
  const stack = useWindowDimensions().fontScale >= 1.3;
  const n = Math.max(0, Math.floor(w / 9));
  return (
    <View accessible accessibilityLabel={spoken} style={{ padding: 18, borderRadius: 20, backgroundColor: p.surface, gap: 14 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16 }}>
        <CoinOn logo={from.logo} badge={from.badge} size={44} on={p.surface} />
        <View onLayout={(e) => setW(e.nativeEvent.layout.width)} style={{ flex: 1, height: HEIGHT, flexDirection: 'row', justifyContent: 'space-between' }}>
          {Array.from({ length: n }, (_, i) => (
            <Crossed key={i} i={i} n={n} t={t} passed={state === 'there'} moving={state === 'crossing'} on={p.ink} off={p.bar} />
          ))}
        </View>
        <CoinOn logo={to.logo} badge={to.badge} size={44} on={p.surface} />
      </View>
      <View style={{ flexDirection: stack ? 'column' : 'row', gap: stack ? 10 : 16 }}>
        <End end={from} />
        <End end={to} right={!stack} />
      </View>
    </View>
  );
}
