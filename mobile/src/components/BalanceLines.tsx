import { BlurStyle, Canvas, Fill, ImageShader, Shader, Skia, TileMode, useFont, type SkFont, type SkImage } from '@shopify/react-native-skia';
import { useEffect, useMemo } from 'react';
import { PixelRatio } from 'react-native';
import { Easing, useDerivedValue, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';

import { RIBS } from '@/components/ribs';
import { LINES, NO_LINES } from '@/data/balanceLine';
import { font, fontFiles, usePalette, useTheme } from '@/theme';

/** The least room Home's lines and glass take. The number keeps the top 100 of it, and the lines the rest. */
export const HERO_H = 184;

/** What the glass is seen to cover. Never the real amount: a picture of the screen holds nothing to undo. */
const STANDS_IN = '$0,000.00';

const effect = Skia.RuntimeEffect.Make(RIBS);

const LIGHT = { from: ['#F1F8F3', '#D5EADC', '#B4D8C1'], glow: ['rgba(255,255,255,0.95)', 'rgba(255,255,255,0)'], ink: '#0B0C0E' };
const DARK = { from: ['#12241B', '#1D3D2C', '#33664A'], glow: ['rgba(116,190,148,0.5)', 'rgba(116,190,148,0)'], ink: '#EEF4F0' };

/** The soft light behind the glass, and the figures standing in for the balance, already out of focus. Drawn once, at 1x: nothing in it is sharp. */
function behindGlass(w: number, h: number, night: boolean, face: SkFont | null): SkImage | null {
  const surface = Skia.Surface.Make(Math.ceil(w), Math.ceil(h));
  if (!surface) return null;
  const canvas = surface.getCanvas();
  const c = night ? DARK : LIGHT;
  const all = Skia.XYWHRect(0, 0, Math.ceil(w), Math.ceil(h));
  const paint = Skia.Paint();
  paint.setShader(Skia.Shader.MakeLinearGradient(Skia.Point(0, h), Skia.Point(w, 0), c.from.map((x) => Skia.Color(x)), night ? [0, 0.45, 1] : [0, 0.5, 1], TileMode.Clamp));
  canvas.drawRect(all, paint);
  paint.setShader(Skia.Shader.MakeRadialGradient(Skia.Point(w * 0.78, h * 0.16), Math.max(w, h) * 0.62, c.glow.map((x) => Skia.Color(x)), [0, 1], TileMode.Clamp));
  canvas.drawRect(all, paint);
  if (face) {
    const text = Skia.Paint();
    text.setColor(Skia.Color(c.ink));
    text.setMaskFilter(Skia.MaskFilter.MakeBlur(BlurStyle.Normal, 4, true));
    canvas.drawText(STANDS_IN, -1, 52, text, face);
  }
  surface.flush();
  return surface.makeImageSnapshot();
}

/** How far line `i` has come at `at`: each starts a moment after the one to its left, and all are there at 1. */
function settle(at: number, i: number): number {
  'worklet';
  const x = 1 - Math.min(1, Math.max(0, at * 1.6 - (i / LINES) * 0.6));
  return 1 - x * x * x;
}

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

/**
 * The balance over time as 36 lines, which close into ribbed glass while amounts are
 * hidden. `closed` runs 0 (lines) to 1 (glass) and is the caller's, so the number under
 * it can leave in step. Decoration to a screen reader: the balance is said by its button.
 */
export function BalanceLines({ width, height = HERO_H, heights, closed }: { width: number; height?: number; heights: readonly number[]; closed: SharedValue<number> }) {
  const p = usePalette();
  const night = useTheme().scheme === 'dark';
  const face = useFont(fontFiles[font.medium], 44);
  const behind = useMemo(() => behindGlass(width, height, night, face), [width, height, night, face]);

  // New heights grow out of the old ones, from the left. The first ones grow out of the ground.
  const from = useSharedValue<number[]>([...NO_LINES]);
  const to = useSharedValue<number[]>([...NO_LINES]);
  const step = useSharedValue(1);
  const key = heights.map((h) => h.toFixed(1)).join();
  useEffect(() => {
    const at = step.get();
    const a = from.get();
    const b = to.get();
    from.set(b.map((h, i) => a[i]! + (h - a[i]!) * settle(at, i)));
    to.set([...heights]);
    step.set(0);
    step.set(withTiming(1, { duration: 900, easing: Easing.linear }));
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const still = useMemo(
    () => ({ size: [width, height], px: 1 / PixelRatio.get(), spread: 2.6, corner: 28, night: night ? 1 : 0, ink: rgb(p.ink), bar: rgb(p.bar) }),
    [width, height, night, p.ink, p.bar],
  );
  const uniforms = useDerivedValue(() => {
    const a = from.value;
    const b = to.value;
    const at = step.value;
    const v: number[] = [];
    for (let i = 0; i < LINES; i++) v.push(a[i]! + (b[i]! - a[i]!) * settle(at, i));
    return { ...still, q: closed.value, v };
  });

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
