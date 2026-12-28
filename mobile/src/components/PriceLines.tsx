import * as Haptics from 'expo-haptics';
import { useWindowDimensions, View } from 'react-native';
import { useSharedValue } from 'react-native-reanimated';

import { BalanceLines } from '@/components/BalanceLines';
import { useLineTouch } from '@/components/useLineTouch';
import { LINES, NO_LINES } from '@/data/balanceLine';
import { weekLines, type Point } from '@/money/coinMarkets';
import { MARGIN } from '@/theme';

/**
 * A coin's prices as the app's 36 lines. Slide across to read the price at a moment; let go
 * and it is now again. A price is public, so these never turn to glass.
 */
export function PriceLines({ points, height, at, onAt, spoken }: { points: readonly Point[] | null; height: number; /** The line under the finger, or null for now. */ at: number | null; onAt: (i: number | null) => void; spoken: string }) {
  const width = useWindowDimensions().width - MARGIN * 2;
  const open = useSharedValue(0);
  const heights = points ? weekLines(points.map((p) => p.usd), LINES, height - 8) : [...NO_LINES];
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
  );
  return (
    <View {...(points ? pan.panHandlers : {})} accessible accessibilityLabel={spoken} style={{ height }}>
      <BalanceLines width={width} height={height} heights={heights} closed={open} figures={false} lit={at === null ? undefined : [at, at]} />
    </View>
  );
}
