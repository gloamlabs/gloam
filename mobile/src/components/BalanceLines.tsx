import { Canvas, Fill, ImageShader, Shader, Skia, useFont } from '@shopify/react-native-skia';
import { useEffect, useMemo } from 'react';
import { PixelRatio } from 'react-native';
import { Easing, useDerivedValue, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';

import { behindGlass } from '@/components/behindGlass';
import { RIBS } from '@/components/ribs';
import { LINES, NO_LINES } from '@/data/balanceLine';
import { font, fontFiles, usePalette, useTheme } from '@/theme';

/** The least room Home's lines and glass take. The number keeps the top 100 of it, and the lines the rest. */
export const HERO_H = 184;

/** What the glass is seen to cover. Never the real amount: a picture of the screen holds nothing to undo. */
const STANDS_IN = '$0,000.00';

const TODAY = [LINES - 1, LINES - 1] as const;
const PLAIN: readonly number[] = NO_LINES.map(() => 0);

const effect = Skia.RuntimeEffect.Make(RIBS);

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
export function BalanceLines({ width, height = HERO_H, heights, closed, lit = TODAY, ways = PLAIN, figures = true }: { width: number; height?: number; heights: readonly number[]; closed: SharedValue<number>; /** The first and last line drawn in ink. Today's alone unless the lines are a split. */ lit?: readonly [number, number]; /** Each line green where it rose (1), red where it fell (-1), or as `lit` has it (0). */ ways?: readonly number[]; /** Whether an amount is seen behind the glass. Not when none is under it. */ figures?: boolean }) {
  const p = usePalette();
  const night = useTheme().scheme === 'dark';
  const face = useFont(fontFiles[font.medium], 44);
  const behind = useMemo(() => behindGlass(width, height, night, face, figures ? [{ text: STANDS_IN, x: -1, y: 52 }] : []), [width, height, night, face, figures]);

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

  const first = useSharedValue(lit[0]);
  const final = useSharedValue(lit[1]);
  const [a, b] = lit;
  useEffect(() => {
    first.set(withTiming(a, { duration: 360, easing: Easing.inOut(Easing.cubic) }));
    final.set(withTiming(b, { duration: 360, easing: Easing.inOut(Easing.cubic) }));
  }, [a, b, first, final]);

  const still = useMemo(
    () => ({ size: [width, height], px: 1 / PixelRatio.get(), spread: 2.6, corner: 28, night: night ? 1 : 0, ink: rgb(p.ink), bar: rgb(p.bar), way: [...ways], up: rgb(p.up), down: rgb(p.danger) }),
    [width, height, night, p.ink, p.bar, p.up, p.danger, ways],
  );
  const uniforms = useDerivedValue(() => {
    const a = from.value;
    const b = to.value;
    const at = step.value;
    const v: number[] = [];
    for (let i = 0; i < LINES; i++) v.push(a[i]! + (b[i]! - a[i]!) * settle(at, i));
    return { ...still, q: closed.value, v, lit: [first.value, final.value] };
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
