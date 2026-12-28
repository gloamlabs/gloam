import * as Haptics from 'expo-haptics';
import { useEffect } from 'react';
import { useWindowDimensions, View } from 'react-native';
import Animated, { FadeInDown, useAnimatedStyle, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';
import { formatUnits } from 'viem';

import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { commas } from '@/data/amounts';
import { MARGIN, usePalette } from '@/theme';

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', '<'];

/**
 * How many decimals an amount can be typed to: cents for a stablecoin, six for
 * a coin like ETH or BTC, so a small balance can still be sent in full.
 */
export function placesFor(decimals: number, stable: boolean): number {
  return stable ? 2 : Math.min(decimals, 6);
}

/** A balance as a typed amount, cut down to `places` so it never asks for more than is there. To the cent, it has both cents. */
export function typedOf(v: bigint, decimals: number, places: number): string {
  const [whole, frac = ''] = formatUnits(v, decimals).split('.');
  const cut = frac.slice(0, places).replace(/0+$/, '');
  return cut ? `${whole}.${places === 2 ? cut.padEnd(2, '0') : cut}` : whole;
}

/** Turns a key press into the next amount string, or null if it isn't allowed. */
export function nextAmount(cur: string, key: string, places = 2): string | null {
  if (key === '<') return cur.length <= 1 ? '0' : cur.slice(0, -1);
  if (key === '.') return cur.includes('.') ? null : cur + '.';
  const [, dec] = cur.split('.');
  if (dec !== undefined && dec.length >= places) return null;
  if (cur === '0') return key;
  if (cur.replace('.', '').length >= 7 + places) return null;
  return cur + key;
}

export function Keypad({ onKey }: { onKey: (k: string) => void }) {
  const p = usePalette();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 6 }}>
      {KEYS.map((k) => (
        <Press
          key={k}
          haptic="none"
          scaleTo={0.9}
          onPress={() => {
            Haptics.selectionAsync();
            onKey(k);
          }}
          accessibilityLabel={k === '<' ? 'Delete' : k === '.' ? 'Decimal point' : k}
          style={{ width: '33.333%', height: 58, alignItems: 'center', justifyContent: 'center' }}>
          {k === '<' ? <Icon name="back" size={22} color={p.text} /> : <T size={24} weight="medium" tnum={false}>{k}</T>}
        </Press>
      ))}
    </View>
  );
}

/** The amount being typed: each new figure rises into place; a refused key shakes it. */
/** The amount being typed. `prefix` is "$" for dollars; an empty prefix is for a coin shown by its symbol. */
export function TypedAmount({ value, shakeKey, prefix = '$', left }: { value: string; shakeKey: number; prefix?: string; /** On a page the amount starts on the margin, like the balance does. */ left?: boolean }) {
  const x = useSharedValue(0);
  // Shake when the key count changes (not on first show), outside render.
  useEffect(() => {
    if (shakeKey === 0) return;
    x.set(withSequence(withTiming(-8, { duration: 50 }), withTiming(8, { duration: 50 }), withTiming(-5, { duration: 50 }), withTiming(0, { duration: 50 })));
  }, [shakeKey, x]);
  const anim = useAnimatedStyle(() => ({ transform: [{ translateX: x.value }] }));
  const { width, fontScale } = useWindowDimensions();
  const text = commas(value || '0');
  // Aeonik Medium: a figure is a little over half its size wide, a comma or the point about a quarter. It shrinks only once it would not fit.
  const wide = [...`${prefix}${text}`].reduce((w, c) => w + (c === ',' || c === '.' ? 0.26 : 0.6), 0);
  const size = Math.min(left ? 56 : 44, Math.floor((width - MARGIN * 2) / (wide * Math.min(fontScale, 1.15))));
  // A figure keeps its place among the figures and a comma among the commas, so only the new one moves.
  const parts = [...text].map((c, i) => ({ c, key: c === ',' ? `,${text.slice(i).split(',').length}` : `${c}${text.slice(0, i).replaceAll(',', '').length}` }));
  return (
    <Animated.View
      accessible
      accessibilityLabel={`Amount, ${prefix}${text}`}
      accessibilityLiveRegion="polite"
      style={[{ flexDirection: 'row', alignItems: 'baseline', justifyContent: left ? 'flex-start' : 'center', height: left ? 68 : 62, marginLeft: left ? -2 : 0 }, anim]}>
      {prefix ? (
        <T size={size} weight="medium" tone={left ? (value === '0' ? 'faint' : 'text') : 'soft'} tight tnum={false} style={{ marginRight: left ? 0 : Math.round(size * 0.12) }}>
          {prefix}
        </T>
      ) : null}
      {parts.map(({ c, key }) => (
        <Animated.View key={key} entering={FadeInDown.duration(160)}>
          <T size={size} weight="medium" tone={left && value === '0' ? 'faint' : 'text'} tight tnum={false}>
            {c}
          </T>
        </Animated.View>
      ))}
    </Animated.View>
  );
}
