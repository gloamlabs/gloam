import * as Haptics from 'expo-haptics';
import { useEffect, useMemo } from 'react';
import { PanResponder, useWindowDimensions, View } from 'react-native';
import { Easing, useSharedValue, withTiming } from 'react-native-reanimated';

import { BalanceLines } from '@/components/BalanceLines';
import { Press } from '@/components/Press';
import { CLOSE_MS, LIFT_MS } from '@/components/ribs';
import { T } from '@/components/T';
import { LINES } from '@/data/balanceLine';
import { dayHeights, lastDays, nearestDay } from '@/data/days';
import type { Move } from '@/data/mock';
import { dayLabel } from '@/data/time';
import { MARGIN } from '@/theme';

const TALL = 84;
const HEIGHT = 92;

const payments = (n: number) => `${n} ${n === 1 ? 'payment' : 'payments'}`;

/**
 * The last 36 days, one line each, as tall as what moved that day. Tap or slide to a day to
 * look at it alone. While amounts are hidden the lines are glass, and the days can't be read off them.
 */
export function DayLines({ moves, sealed, day, onDay }: { moves: readonly Move[]; sealed: boolean; /** The day being looked at (its start), or null for all of them. */ day: number | null; onDay: (start: number | null) => void }) {
  const width = useWindowDimensions().width - MARGIN * 2;
  const days = useMemo(() => lastDays(moves), [moves]);
  const heights = useMemo(() => dayHeights(days, TALL), [days]);
  const at = day === null ? -1 : days.findIndex((d) => d.start === day);
  const total = days.reduce((t, d) => t + d.count, 0);

  const closed = useSharedValue(sealed ? 1 : 0);
  useEffect(() => {
    closed.set(withTiming(sealed ? 1 : 0, { duration: sealed ? CLOSE_MS : LIFT_MS, easing: Easing.linear }));
  }, [sealed, closed]);

  // The line under the finger, so passing the same one twice says nothing twice.
  const on = useSharedValue(at);
  useEffect(() => {
    on.set(at);
  }, [at, on]);
  const pan = useMemo(() => {
    const move = (page: number) => {
      const to = nearestDay(days, Math.min(LINES - 1, Math.max(0, Math.floor(((page - MARGIN) / width) * LINES))));
      if (to === null || to === on.get()) return;
      on.set(to);
      void Haptics.selectionAsync();
      onDay(days[to]!.start);
    };
    const across = (g: { dx: number; dy: number }) => Math.abs(g.dx) > 4 && Math.abs(g.dx) > Math.abs(g.dy);
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, g) => across(g),
      // Up and down stays the page's: it scrolls.
      onPanResponderTerminationRequest: (_, g) => !across(g),
      onPanResponderMove: (e, g) => {
        if (across(g)) move(e.nativeEvent.pageX);
      },
      // A tap picks as it lifts, so a finger that came down to scroll picks nothing.
      onPanResponderRelease: (e, g) => {
        if (Math.abs(g.dy) < 8) move(e.nativeEvent.pageX);
      },
    });
  }, [days, width, on, onDay]);
  const step = (by: 1 | -1) => {
    const from = at < 0 ? (by < 0 ? LINES : -1) : at;
    for (let i = from + by; i >= 0 && i < LINES; i += by) if (days[i]!.count) return onDay(days[i]!.start);
  };

  if (!total) return null;
  const label = at < 0 ? `${payments(total)} in the last ${LINES} days` : `${dayLabel(days[at]!.start)}, ${payments(days[at]!.count)}`;
  return (
    <View>
      <View
        {...(sealed ? {} : pan.panHandlers)}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={label}
        accessibilityHint="Swipe up or down to look at one day"
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={(e) => step(e.nativeEvent.actionName === 'increment' ? 1 : -1)}
        style={{ height: HEIGHT }}>
        <BalanceLines width={width} height={HEIGHT} heights={heights} closed={closed} figures={false} lit={at < 0 ? undefined : [at, at]} />
      </View>
      <View style={{ height: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <T size={13} weight="medium" tone={at < 0 ? 'soft' : 'text'} numberOfLines={1} style={{ flexShrink: 1 }}>
          {label}
        </T>
        {at < 0 ? null : (
          <Press haptic="select" onPress={() => onDay(null)} style={{ height: 44, justifyContent: 'center', paddingLeft: 16 }}>
            <T size={13} weight="medium" tone="soft">
              Show all
            </T>
          </Press>
        )}
      </View>
    </View>
  );
}
