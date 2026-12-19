import { View } from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { usePalette } from '@/theme';

/**
 * A soft fade from the screen colour at one edge of a scrolling list, so rows
 * slide out of sight instead of being cut off under a fixed header. Put it in
 * the list's parent, after the list.
 */
export function EdgeFade({ edge = 'top', height = 18 }: { edge?: 'top' | 'bottom'; height?: number }) {
  const p = usePalette();
  const top = edge === 'top';
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, height, [edge]: 0 }}>
      <Svg width="100%" height="100%">
        <Defs>
          <LinearGradient id={`edge-${edge}`} x1="0" y1={top ? '0' : '1'} x2="0" y2={top ? '1' : '0'}>
            <Stop offset="0" stopColor={p.bg} stopOpacity={1} />
            <Stop offset="1" stopColor={p.bg} stopOpacity={0} />
          </LinearGradient>
        </Defs>
        <Rect x="0" y="0" width="100%" height="100%" fill={`url(#edge-${edge})`} />
      </Svg>
    </View>
  );
}
