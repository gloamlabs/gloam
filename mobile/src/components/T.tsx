import { type ReactNode, useEffect } from 'react';
import { AccessibilityInfo, Platform, Text, type TextProps, type TextStyle } from 'react-native';

import { font, usePalette } from '@/theme';

type Tone = 'text' | 'soft' | 'faint' | 'seal' | 'onInk' | 'danger' | /** A price that rose. */ 'up' | /** A price that fell. */ 'down';
type Weight = 'regular' | 'medium' | 'bold';

/** The plain words inside a T, for a screen reader. */
function words(c: ReactNode): string {
  if (typeof c === 'string' || typeof c === 'number') return String(c);
  if (Array.isArray(c)) return c.map(words).join('');
  return '';
}

/** Read a line out without moving the screen reader's place (queued, so it doesn't cut off what's being read). */
function say(text: string) {
  if (typeof AccessibilityInfo.announceForAccessibilityWithOptions === 'function') {
    AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true });
  } else {
    AccessibilityInfo.announceForAccessibility?.(text);
  }
}

/** Android cuts a line off at its own height, so there it holds the whole letter: at 1.04 the tails of y, p, $ and @ were gone. */
const TIGHT = Platform.OS === 'android' ? 1.22 : 1.04;

export function T({
  size = 16,
  weight = 'regular',
  tone = 'text',
  tight,
  tnum = true,
  announce,
  style,
  ...rest
}: TextProps & { size?: number; weight?: Weight; tone?: Tone; tight?: boolean; tnum?: boolean; announce?: boolean }) {
  const p = usePalette();
  // An error that appears after a tap or a slide is read out, so someone who can't see it still hears why nothing moved.
  const spoken = announce ? words(rest.children) : '';
  useEffect(() => {
    if (spoken) say(spoken);
  }, [spoken]);
  const color = {
    text: p.text,
    soft: p.textSoft,
    faint: p.textFaint,
    seal: p.sealText,
    onInk: p.onInk,
    danger: p.danger,
    up: p.up,
    down: p.danger,
  }[tone];
  const base: TextStyle = {
    fontFamily: font[weight],
    fontSize: size,
    color,
    letterSpacing: size >= 26 ? -size * 0.03 : size >= 20 ? -0.3 : 0,
    lineHeight: tight ? size * TIGHT : size * 1.35,
    fontVariant: tnum ? ['tabular-nums'] : [],
  };
  // Follows the phone's text size, but big type (balances, titles) is already large and grows less, so nothing clips.
  const cap = size >= 40 ? 1.15 : size >= 24 ? 1.3 : 1.5;
  return <Text maxFontSizeMultiplier={cap} {...rest} style={[base, style]} />;
}
