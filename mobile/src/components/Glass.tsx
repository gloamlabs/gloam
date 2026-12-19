import { GlassView, isLiquidGlassAvailable } from 'expo-glass-effect';
import { useEffect, useState } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';

import { usePalette, useTheme } from '@/theme';

const LIQUID = Platform.OS === 'ios' && isLiquidGlassAvailable();

/**
 * Whether to draw Liquid Glass right now: iOS 26 and later, and not while the
 * person has Reduce Transparency on (the system can still report glass as
 * available then, so it is checked here, and followed if it changes).
 */
export function useLiquidGlass() {
  const [clear, setClear] = useState(LIQUID);
  useEffect(() => {
    if (!LIQUID) return;
    let live = true;
    void AccessibilityInfo.isReduceTransparencyEnabled().then((reduced) => {
      if (live) setClear(!reduced);
    });
    const sub = AccessibilityInfo.addEventListener('reduceTransparencyChanged', (reduced) => setClear(!reduced));
    return () => {
      live = false;
      sub.remove();
    };
  }, []);
  return clear;
}

/**
 * Apple's Liquid Glass (iOS 26 and later) behind the floating tab bar; a quiet
 * solid surface everywhere else, and when Reduce Transparency is on. Glass is
 * for the navigation layer only: on content (Home's buttons, the eye) it went
 * milky in light mode, so those use the plain surface fill. Fills its parent,
 * so put it first in a rounded, clipped container.
 */
export function GlassFill({ radius, interactive }: { radius: number; interactive?: boolean }) {
  const p = usePalette();
  const { scheme } = useTheme();
  const glass = useLiquidGlass();
  const style: StyleProp<ViewStyle> = [StyleSheet.absoluteFill, { borderRadius: radius }];
  if (glass) return <GlassView style={style} isInteractive={interactive} colorScheme={scheme} />;
  return <View style={[style, { backgroundColor: p.surface }]} />;
}
