import { Canvas, Fill, Shader, Skia } from '@shopify/react-native-skia';
import { useMemo } from 'react';
import { PixelRatio } from 'react-native';
import { useDerivedValue, type SharedValue } from 'react-native-reanimated';

import { PANE, PANE_RIBS } from '@/components/ribs';
import { usePalette, useTheme } from '@/theme';

const effect = Skia.RuntimeEffect.Make(PANE);
const GROUND = Array.from({ length: PANE_RIBS }, () => 0);
const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

/** Whether this phone can draw the glass at all. Where it can't, a plain cover does its job. */
export const HAS_PANE = effect !== null;

/** One pane of ribbed glass, this big. `closed` 1 is whole; towards 0 its ribs thin into lines and drop away. */
export function Pane({ width, height, closed }: { width: number; height: number; closed: SharedValue<number> }) {
  const p = usePalette();
  const night = useTheme().scheme === 'dark';
  const still = useMemo(
    () => ({ size: [width, height], px: 1 / PixelRatio.get(), spread: 4, corner: 0, night: night ? 1 : 0, v: GROUND, ink: rgb(p.ink), bar: rgb(p.bar), lit: [PANE_RIBS - 1, PANE_RIBS - 1] }),
    [width, height, night, p.ink, p.bar],
  );
  const uniforms = useDerivedValue(() => ({ ...still, q: closed.value }));
  if (!effect) return null;
  return (
    <Canvas colorSpace="srgb" highBitDepth style={{ width, height }} pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Fill>
        <Shader source={effect} uniforms={uniforms} />
      </Fill>
    </Canvas>
  );
}
