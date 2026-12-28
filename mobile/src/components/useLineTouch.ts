import { useMemo } from 'react';
import { PanResponder } from 'react-native';

import { LINES } from '@/data/balanceLine';
import { MARGIN } from '@/theme';

/**
 * A finger on the app's lines, or a chart's candles: which of them it is over, by tapping or sliding across.
 * Up and down stays the page's, so it still scrolls. `onLift` runs once the finger is gone.
 */
export function useLineTouch(width: number, onLine: (i: number) => void, onLift?: () => void, count = LINES) {
  return useMemo(() => {
    const move = (page: number) => onLine(Math.min(count - 1, Math.max(0, Math.floor(((page - MARGIN) / width) * count))));
    const across = (g: { dx: number; dy: number }) => Math.abs(g.dx) > 4 && Math.abs(g.dx) > Math.abs(g.dy);
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, g) => across(g),
      onPanResponderTerminationRequest: (_, g) => !across(g),
      onPanResponderMove: (e, g) => {
        if (across(g)) move(e.nativeEvent.pageX);
      },
      // A tap picks as it lifts, so a finger that came down to scroll picks nothing.
      onPanResponderRelease: (e, g) => {
        if (Math.abs(g.dy) < 8) move(e.nativeEvent.pageX);
        onLift?.();
      },
      onPanResponderTerminate: () => onLift?.(),
    });
  }, [width, onLine, onLift, count]);
}
