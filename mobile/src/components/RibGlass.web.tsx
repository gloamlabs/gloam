import { View } from 'react-native';

import type { Shape } from '@/components/behindGlass';
import { usePalette } from '@/theme';

/** The browser preview's stand-in: a plain pane. The ribbed glass is drawn on the phone only. */
export function RibGlass({ width, height, corner = 22 }: { width: number; height: number; shapes?: readonly Shape[]; size?: number; corner?: number; delay?: number }) {
  const p = usePalette();
  return <View pointerEvents="none" style={{ width, height, borderRadius: corner, backgroundColor: p.sealSoft }} />;
}
