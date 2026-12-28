import { Canvas, Fill, ImageShader, Shader, Skia, useFont } from '@shopify/react-native-skia';
import { useEffect, useMemo } from 'react';
import { PixelRatio } from 'react-native';
import { Easing, useDerivedValue, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';

import { behindGlass, type Shape } from '@/components/behindGlass';
import { CLOSE_MS, RIBS } from '@/components/ribs';
import { NO_LINES } from '@/data/balanceLine';
import { font, fontFiles, usePalette, useTheme } from '@/theme';

const effect = Skia.RuntimeEffect.Make(RIBS);
const GROUND = NO_LINES.map(() => 0);
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

/**
 * A piece of ribbed glass. Its lines rise and close as it appears, so it is always seen
 * being drawn over what it hides. `shapes` are stand-ins for the words behind it.
 */
export function RibGlass({ width, height, shapes = [], size = 30, corner = 22, delay = 160 }: { width: number; height: number; shapes?: readonly Shape[]; size?: number; corner?: number; delay?: number }) {
  const p = usePalette();
  const night = useTheme().scheme === 'dark';
  const face = useFont(fontFiles[font.medium], size);
  const key = shapes.map((s) => `${s.text}${s.x}${s.y}`).join();
  const behind = useMemo(() => behindGlass(width, height, night, face, shapes, Math.max(2, size / 11)), [width, height, night, face, key]); // eslint-disable-line react-hooks/exhaustive-deps
  const closed = useSharedValue(0);
  useEffect(() => {
    closed.set(withDelay(delay, withTiming(1, { duration: CLOSE_MS, easing: Easing.linear })));
  }, [closed, delay]);
  const still = useMemo(
    () => ({ size: [width, height], px: 1 / PixelRatio.get(), spread: 2.6, corner, night: night ? 1 : 0, v: GROUND, ink: rgb(p.bar), bar: rgb(p.bar), lit: [0, 0], way: GROUND, up: rgb(p.bar), down: rgb(p.bar) }),
    [width, height, corner, night, p.bar],
  );
  const uniforms = useDerivedValue(() => ({ ...still, q: closed.value }));
  if (!effect || !behind) return null;
  return (
    <Canvas colorSpace="srgb" highBitDepth style={{ width, height }} pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Fill>
        <Shader source={effect} uniforms={uniforms}>
          <ImageShader image={behind} fit="fill" tx="clamp" ty="clamp" rect={{ x: 0, y: 0, width, height }} />
        </Shader>
      </Fill>
    </Canvas>
  );
}
