import { View } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';

import { T } from '@/components/T';
import { Image } from 'expo-image';

import { coinLogo, usd, type Coin } from '@/data/mock';
import { ease, usePalette } from '@/theme';

/** What a screen reader says for an amount: one value, or "Hidden" while sealed. */
export function spokenAmount(value: number, sealed?: boolean, sign?: '+' | '−'): string {
  if (sealed) return 'Hidden';
  const { whole, cents } = usd(value);
  const lead = sign === '−' ? 'minus ' : sign === '+' ? 'plus ' : '';
  return lead + '$' + whole + '.' + cents;
}

/** The balance's size. */
export const HERO = 46;

/**
 * A dollar amount that can seal. Sealed, the figures give way to groups of
 * dots (Gloam's mark for "hidden"), so nobody reads it over your shoulder.
 */
export function Amount({
  value,
  size = HERO,
  sealed,
  sign,
  weight = 'medium',
  still,
}: {
  value: number;
  size?: number;
  sealed?: boolean;
  sign?: '+' | '−';
  weight?: 'regular' | 'medium' | 'bold';
  /** Changing under a finger: the figures swap without a fade. */
  still?: boolean;
}) {
  const p = usePalette();
  const { whole, cents } = usd(value);
  // Big figures sit closer together than words do.
  const close = size >= 28 ? { letterSpacing: -size * 0.026 } : undefined;

  if (sealed) {
    const dot = Math.max(5, Math.round(size * 0.17));
    // Four, like every other hidden amount in the app.
    const groups = [4];
    return (
      <View accessible accessibilityLabel="Hidden" style={{ height: size * 1.04, flexDirection: 'row', alignItems: 'center', gap: dot * 1.4 }}>
        {groups.map((n, g) => (
          <View key={g} style={{ flexDirection: 'row', gap: dot * 0.55 }}>
            {Array.from({ length: n }).map((_, i) => (
              <Animated.View
                key={i}
                entering={FadeIn.delay((g * 4 + i) * 18).duration(220).easing(ease)}
                style={{ width: dot, height: dot, borderRadius: dot, backgroundColor: p.text }}
              />
            ))}
          </View>
        ))}
      </View>
    );
  }

  return (
    <Animated.View
      accessible
      accessibilityLabel={spokenAmount(value, false, sign)}
      entering={still ? undefined : FadeIn.duration(220)}
      exiting={still ? undefined : FadeOut.duration(120)}
      style={{ flexDirection: 'row', alignItems: 'baseline' }}>
      <T size={size} weight={weight} tight tnum={false} style={close}>
        {sign ?? ''}${whole}
      </T>
      <T size={size} weight={weight} tight tnum={false} style={[close, { color: p.off }]}>
        .{cents}
      </T>
    </Animated.View>
  );
}

/** The size that keeps a dollar amount on one line of `width`, at the phone's own text size: `size` until it would not fit. */
export function fitAmount(value: number, width: number, size: number, fontScale = 1): number {
  const { whole, cents } = usd(value);
  // Aeonik Medium, set close: a figure is a little over half its size wide, a comma or the point about a quarter.
  const wide = [...`$${whole}.${cents}`].reduce((w, c) => w + (c === ',' || c === '.' ? 0.26 : 0.57), 0);
  return Math.min(size, Math.floor(width / (wide * Math.min(fontScale, 1.15))));
}

/** The small inline form for list rows. */
/** `struck`: money that went out and came back (a claim link taken back): shown, crossed out, not counted. */
export function SmallAmount({ value, sealed, sign, coin, struck, strong }: { value: number; sealed?: boolean; sign?: '+' | '−'; coin?: Coin; struck?: boolean; /** What is held, not what moved: full ink. */ strong?: boolean }) {
  const p = usePalette();
  if (sealed) {
    return (
      <View accessible accessibilityLabel="Hidden" style={{ flexDirection: 'row', gap: 3 }}>
        {[0, 1, 2, 3].map((i) => (
          <View key={i} style={{ width: 4, height: 4, borderRadius: 4, backgroundColor: p.textFaint }} />
        ))}
      </View>
    );
  }
  const { whole, cents } = usd(value);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
      {coin ? <Image source={coinLogo[coin]} style={{ width: 18, height: 18, borderRadius: 9 }} accessibilityLabel={coin} /> : null}
      <T size={15} weight="medium" tone={struck ? 'faint' : sign === '+' || strong ? 'text' : 'soft'} style={struck ? { textDecorationLine: 'line-through' } : undefined}>
        {struck ? '' : (sign ?? '')}${whole}.{cents}
      </T>
    </View>
  );
}
