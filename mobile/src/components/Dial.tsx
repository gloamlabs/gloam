import { Canvas, Fill, Shader, Skia } from '@shopify/react-native-skia';
import * as Haptics from 'expo-haptics';
import { useEffect, useMemo } from 'react';
import { PanResponder, PixelRatio, View } from 'react-native';
import { useDerivedValue, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';

import { usePalette } from '@/theme';

/** How many lines there are to stop at. Line 0 is nothing, the last is all of it. */
export const DIAL = 41;
const H = 84;

const effect = Skia.RuntimeEffect.Make(`
uniform float2 size;
uniform float px;
uniform float at;     // the line under the finger
uniform float press;  // 1 while it is held
uniform float3 ink;
uniform float3 bar;
const float N = ${DIAL}.0;
const float LINE = 2.0;
half4 main(float2 xy) {
  float pitch = (size.x - LINE) / (N - 1.0);
  float i = clamp(floor((xy.x - LINE / 2.0) / pitch + 0.5), 0.0, N - 1.0);
  float d = i - at;
  float near = exp(-d * d / 9.0);
  float here = clamp(1.0 - abs(d), 0.0, 1.0);
  float h = 38.0 + near * press * 30.0 + here * 12.0;
  float2 mid = float2(i * pitch + LINE / 2.0, size.y - h / 2.0);
  float2 k = abs(xy - mid) - float2(LINE / 2.0, h / 2.0) + LINE / 2.0;
  float dist = length(max(k, float2(0.0))) + min(max(k.x, k.y), 0.0) - LINE / 2.0;
  float a = clamp(0.5 - dist / px, 0.0, 1.0);
  float3 col = mix(bar, ink, clamp(at - i + 0.5, 0.0, 1.0));
  return half4(half3(col * a), half(a));
}`);

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);

/**
 * Choose how much by dragging across the lines. They swell under the finger, and each one
 * passed gives a tick. A screen reader gets the same thing as an adjustable value.
 */
export function Dial({ value, onChange, width, says }: { /** 0 to 1. */ value: number; onChange: (v: number) => void; width: number; says: string }) {
  const p = usePalette();
  const last = DIAL - 1;
  const at = useSharedValue(value * last);
  const press = useSharedValue(0);
  const stop = useSharedValue(Math.round(value * last));
  const left = useSharedValue(0);
  useEffect(() => {
    // Set from outside (All, or a new balance): the lines follow.
    if (Math.round(value * last) === stop.get()) return;
    stop.set(Math.round(value * last));
    at.set(withTiming(value * last, { duration: 320 }));
  }, [value, last, at, stop]);
  const pan = useMemo(() => {
    const move = (page: number) => {
      const v = Math.min(last, Math.max(0, ((page - left.get()) / width) * last));
      at.set(v);
      const next = Math.round(v);
      if (next === stop.get()) return;
      stop.set(next);
      void Haptics.selectionAsync();
      onChange(next / last);
    };
    const letGo = () => {
      at.set(withSpring(stop.get(), { damping: 20, stiffness: 260 }));
      press.set(withTiming(0, { duration: 260 }));
    };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: () => true,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (e) => {
        left.set(e.nativeEvent.pageX - e.nativeEvent.locationX);
        press.set(withSpring(1, { damping: 16, stiffness: 220 }));
        move(e.nativeEvent.pageX);
      },
      onPanResponderMove: (e) => move(e.nativeEvent.pageX),
      onPanResponderRelease: letGo,
      onPanResponderTerminate: letGo,
    });
  }, [width, last, at, press, stop, left, onChange]);
  const still = useMemo(() => ({ size: [width, H], px: 1 / PixelRatio.get(), ink: rgb(p.ink), bar: rgb(p.bar) }), [width, p.ink, p.bar]);
  const uniforms = useDerivedValue(() => ({ ...still, at: at.value, press: press.value }));
  const step = (by: number) => onChange(Math.min(1, Math.max(0, (Math.round(value * last) + by) / last)));
  return (
    <View
      {...pan.panHandlers}
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel="How much"
      accessibilityValue={{ text: says }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(e) => step(e.nativeEvent.actionName === 'increment' ? 2 : -2)}
      style={{ width, height: H }}>
      {effect ? (
        <Canvas colorSpace="srgb" style={{ width, height: H }} pointerEvents="none">
          <Fill>
            <Shader source={effect} uniforms={uniforms} />
          </Fill>
        </Canvas>
      ) : null}
    </View>
  );
}
