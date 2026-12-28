import * as Haptics from 'expo-haptics';
import { useEffect } from 'react';
import { useWindowDimensions, View } from 'react-native';
import Animated, { Easing, FadeIn, useAnimatedProps, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import Svg, { Path } from 'react-native-svg';

import { T } from '@/components/T';
import { useLineTouch } from '@/components/useLineTouch';
import { dollars } from '@/data/prices';
import type { Candle } from '@/money/coinMarkets';
import { MARGIN, usePalette } from '@/theme';

const Drawn = Animated.createAnimatedComponent(Path);

/** Room over the highest and under the lowest for the price it reached. */
const ROOM = 20;
const STROKE = 1.3;

/** How far candle `i` of `n` has come at `at`: each starts a moment after the one to its left. */
function settle(at: number, i: number, n: number): number {
  'worklet';
  const x = 1 - Math.min(1, Math.max(0, at * 1.6 - (i / n) * 0.6));
  return 1 - x * x * x;
}

/** One candle: its reach as a thin line, and its open to its close as the body. Never thinner than a hair, so a still one shows. */
function shape(x: number, open: number, high: number, low: number, close: number, wide: number): string {
  'worklet';
  const top = Math.min(open, close);
  const tall = Math.max(0.6, Math.abs(open - close));
  const w = wide / 2;
  return `M${x} ${high}V${low}M${x - w} ${top}H${x + w}V${top + tall}H${x - w}Z`;
}

/** How wide a body is, for candles `slot` apart. */
function bodyOf(slot: number): number {
  'worklet';
  return Math.min(10, Math.max(2, slot * 0.62 - STROKE));
}

/** Every candle that rose, or every one that fell, on its way from `a` to `b`. */
function draw(a: number[], b: number[], step: number, width: number, rose: boolean): string {
  'worklet';
  const n = b.length / 4;
  const slot = n ? width / n : width;
  let d = '';
  for (let i = 0; i < n; i++) {
    const k = i * 4;
    // Up the screen is a smaller number, so a close above its open rose.
    if (b[k + 3]! <= b[k]! !== rose) continue;
    const s = settle(step, i, n);
    const v = (j: number) => a[k + j]! + (b[k + j]! - a[k + j]!) * s;
    d += shape((i + 0.5) * slot, v(0), v(1), v(2), v(3), bodyOf(slot));
  }
  return d || 'M0 0';
}

/**
 * A coin's price as candles: green when it closed higher than it opened, red when lower.
 * Slide across to read one; let go and it is now again. The dashed line is the price now.
 */
export function Candles({ candles, height, at, onAt, spoken }: { candles: readonly Candle[] | null; height: number; /** The candle under the finger, or null for now. */ at: number | null; onAt: (i: number | null) => void; spoken: string }) {
  const p = usePalette();
  const width = useWindowDimensions().width - MARGIN * 2;
  const list = candles ?? [];
  const n = list.length;
  const slot = n ? width / n : width;
  const hi = Math.max(...list.map((c) => c.high));
  const lo = Math.min(...list.map((c) => c.low));
  const y = (v: number) => (hi > lo ? ROOM + ((hi - v) / (hi - lo)) * (height - ROOM * 2) : height / 2);
  const x = (i: number) => (i + 0.5) * slot;

  // Each candle as open, high, low, close in points. New ones grow out of the old, or out of their own middle.
  const spots = list.flatMap((c) => [y(c.open), y(c.high), y(c.low), y(c.close)]);
  const now = n ? y(list[n - 1]!.close) : height / 2;
  const from = useSharedValue<number[]>([]);
  const to = useSharedValue<number[]>([]);
  const lineFrom = useSharedValue(now);
  const lineTo = useSharedValue(now);
  const step = useSharedValue(1);
  const key = spots.map((v) => v.toFixed(1)).join();
  useEffect(() => {
    const old = to.get();
    const was = from.get();
    const t = step.get();
    const same = old.length === spots.length;
    from.set(spots.map((v, i) => {
      if (same) return was[i]! + (old[i]! - was[i]!) * settle(t, Math.floor(i / 4), spots.length / 4);
      const first = i - (i % 4);
      return (spots[first]! + spots[first + 3]!) / 2;
    }));
    to.set(spots);
    lineFrom.set(old.length ? lineFrom.get() + (lineTo.get() - lineFrom.get()) * settle(t, 0, 1) : now);
    lineTo.set(now);
    step.set(0);
    step.set(withTiming(1, { duration: 800, easing: Easing.linear }));
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const up = useAnimatedProps(() => ({ d: draw(from.value, to.value, step.value, width, true) }));
  const down = useAnimatedProps(() => ({ d: draw(from.value, to.value, step.value, width, false) }));
  const line = useAnimatedProps(() => {
    const h = lineFrom.value + (lineTo.value - lineFrom.value) * settle(step.value, 0, 1);
    return { d: `M0 ${h}H${width}` };
  });

  const picked = at === null ? undefined : list[at];
  const dim = useSharedValue(1);
  const held = !!picked;
  useEffect(() => {
    dim.set(withTiming(held ? 0.28 : 1, { duration: 160 }));
  }, [held, dim]);
  const rest = useAnimatedStyle(() => ({ opacity: dim.value }));

  // Kept beside the page, not read from it: the touch handler must stay the same one while a finger is down.
  const under = useSharedValue(-1);
  const pan = useLineTouch(
    width,
    (i) => {
      if (i === under.get()) return;
      under.set(i);
      void Haptics.selectionAsync();
      onAt(i);
    },
    () => {
      under.set(-1);
      onAt(null);
    },
    n,
  );

  const top = list.findIndex((c) => c.high === hi);
  const bottom = list.findIndex((c) => c.low === lo);
  return (
    <View {...(n ? pan.panHandlers : {})} accessible accessibilityLabel={spoken} style={{ height }}>
      <View pointerEvents="none">
        <Animated.View style={rest}>
          <Svg width={width} height={height}>
            {n ? <Drawn animatedProps={line} stroke={p.bar} strokeWidth={1} strokeDasharray="2 4" /> : null}
            <Drawn animatedProps={up} fill={p.up} stroke={p.up} strokeWidth={STROKE} strokeLinejoin="round" strokeLinecap="round" />
            <Drawn animatedProps={down} fill={p.danger} stroke={p.danger} strokeWidth={STROKE} strokeLinejoin="round" strokeLinecap="round" />
          </Svg>
        </Animated.View>
        {picked ? (
          <Svg width={width} height={height} style={{ position: 'absolute' }}>
            <Path d={shape(x(at!), y(picked.open), y(picked.high), y(picked.low), y(picked.close), bodyOf(slot))} fill={picked.close >= picked.open ? p.up : p.danger} stroke={picked.close >= picked.open ? p.up : p.danger} strokeWidth={STROKE} strokeLinejoin="round" strokeLinecap="round" />
          </Svg>
        ) : null}
        {n && hi > lo ? (
          <>
            <Reached text={dollars(hi)} x={x(top)} y={0} width={width} />
            <Reached text={dollars(lo)} x={x(bottom)} y={height - ROOM + 4} width={width} />
          </>
        ) : null}
      </View>
    </View>
  );
}

const LABEL = 90;
/** The highest or the lowest price of the chart, by the candle that reached it. */
function Reached({ text, x, y, width }: { text: string; x: number; y: number; width: number }) {
  const left = Math.min(width - LABEL, Math.max(0, x - LABEL / 2));
  const side = x < LABEL / 2 ? 'left' : x > width - LABEL / 2 ? 'right' : 'center';
  return (
    <Animated.View key={text} entering={FadeIn.delay(420).duration(240)} style={{ position: 'absolute', left, top: y, width: LABEL }}>
      <T size={11} tone="soft" maxFontSizeMultiplier={1.15} style={{ textAlign: side }}>
        {text}
      </T>
    </Animated.View>
  );
}
