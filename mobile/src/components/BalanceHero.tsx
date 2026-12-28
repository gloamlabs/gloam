import { useEffect, useMemo, type ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';
import Animated, { Easing, FadeIn, interpolate, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { Amount, fitAmount, HERO, spokenAmount } from '@/components/Amount';
import { BalanceLines, HERO_H } from '@/components/BalanceLines';
import { CLOSE_MS, LIFT_MS } from '@/components/ribs';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { MARGIN, usePalette } from '@/theme';

/**
 * The private balance and its lines. Tap the number and the lines rise over it and
 * become the glass; tap the glass and they fall back into a chart. While `value` is
 * null there is no balance to show or cover, and `instead` stands in its place.
 */
export function BalanceHero({
  title,
  value,
  sealed,
  heights,
  height = HERO_H,
  instead,
  lit,
  ways,
  onSeal,
}: {
  title: string;
  value: number | null;
  sealed: boolean;
  heights: readonly number[];
  height?: number;
  instead?: ReactNode;
  /** The first and last line in ink, when the lines are a split and not a history. */
  lit?: readonly [number, number];
  /** For prices: each line green where it rose (1) or red where it fell (-1). */
  ways?: readonly number[];
  onSeal: (sealed: boolean) => void;
}) {
  const { width: screen, fontScale } = useWindowDimensions();
  const width = screen - MARGIN * 2;
  const shut = sealed && value !== null;
  const closed = useSharedValue(shut ? 1 : 0);
  useEffect(() => {
    // The ribs do their own easing, each in its turn, so the hand that drives them moves evenly.
    closed.set(withTiming(shut ? 1 : 0, { duration: shut ? CLOSE_MS : LIFT_MS, easing: Easing.linear }));
  }, [shut, closed]);
  const number = useAnimatedStyle(() => ({ opacity: interpolate(closed.value, [0.45, 0.8], [1, 0], 'clamp') }));
  const size = useMemo(() => (value === null ? HERO : fitAmount(value, width, HERO, fontScale)), [value, width, fontScale]);

  return (
    <View>
      <T size={13} weight="medium" tone="soft">
        {title}
      </T>
      <Press
        disabled={value === null}
        scaleTo={1}
        haptic="light"
        onPress={() => onSeal(!sealed)}
        accessible={value !== null}
        accessibilityLabel={value === null ? undefined : `${title}, ${spokenAmount(value, sealed)}`}
        accessibilityHint={sealed ? 'Shows your amounts' : 'Hides your amounts'}
        style={{ height, marginTop: 6 }}>
        <View style={{ position: 'absolute', left: 0, right: 0, top: 4, minHeight: 52, justifyContent: 'center' }}>
          {value === null ? (
            instead
          ) : (
            <Animated.View style={[{ marginLeft: -2 }, number]}>
              <Amount value={value} size={size} />
            </Animated.View>
          )}
        </View>
        <BalanceLines width={width} height={height} heights={heights} closed={closed} lit={lit} ways={ways} />
      </Press>
    </View>
  );
}

const SPANS = [
  { value: 'month', label: 'Month' },
  { value: 'year', label: 'Year' },
  { value: 'all', label: 'All' },
] as const;

/** The one quiet line under the balance: how far back the lines go, or what the glass does while it is shut. */
export function UnderBalance({ sealed, span, onSpan }: { sealed: boolean; span: (typeof SPANS)[number]['value']; onSpan: (s: (typeof SPANS)[number]['value']) => void }) {
  const p = usePalette();
  if (sealed) {
    return (
      <Animated.View entering={FadeIn.delay(300).duration(260)} style={{ height: 44, justifyContent: 'center' }}>
        <T size={13} weight="medium" tone="soft">
          Tap the glass to look
        </T>
      </Animated.View>
    );
  }
  return (
    <Animated.View entering={FadeIn.duration(260)} accessibilityRole="tablist" style={{ height: 44, flexDirection: 'row', marginLeft: -10 }}>
      {SPANS.map((s) => {
        const on = s.value === span;
        return (
          <Press
            key={s.value}
            haptic="select"
            onPress={() => onSpan(s.value)}
            accessibilityRole="tab"
            accessibilityLabel={`Balance over ${s.value === 'all' ? 'all time' : `the last ${s.value}`}`}
            accessibilityState={{ selected: on }}
            style={{ height: 44, paddingHorizontal: 10, justifyContent: 'center' }}>
            <T size={13} weight="medium" style={{ color: on ? p.text : p.textSoft }}>
              {s.label}
            </T>
          </Press>
        );
      })}
    </Animated.View>
  );
}
