import { Fragment, useId } from 'react';
import Svg, { Defs, Ellipse, LinearGradient, Path, Stop } from 'react-native-svg';

import { useTheme } from '@/theme';

/** One coin, on the picture's own grid: half its width, half its depth, and how far the next one sits above it. */
export const RX = 9.5;
export const RY = 3.4;
export const COIN = 4.6;
export const SIDE_H = COIN - 0.7;

/** Each stack's middle, and its coins. */
const STACKS = [
  [9.5, 1],
  [31, 3],
  [52.5, 6],
] as const;

const TOP = { light: ['#DDF0E4', '#B4D8C1', '#86BC9C'], dark: ['#8FD3AC', '#5FAE84', '#3E8562'] };
const SIDE = { light: ['#9CCBAF', '#6FAE8A', '#3F8562'], dark: ['#4C9A72', '#3A7D5B', '#24543C'] };

/** What the coins are made of: the glass's green, lit from the left. */
export function Metal({ id }: { id: string }) {
  const c = useTheme().scheme === 'dark' ? 'dark' : 'light';
  return (
    <Defs>
      {(['top', 'side'] as const).map((k) => (
        <LinearGradient key={k} id={`${id}-${k}`} x1="0" y1="0" x2="1" y2="0">
          {(k === 'top' ? TOP : SIDE)[c].map((color, i) => (
            <Stop key={color} offset={i / 2} stopColor={color} />
          ))}
        </LinearGradient>
      ))}
    </Defs>
  );
}

/** `y` is the middle of its top face. */
export function Coin({ x, y, id }: { x: number; y: number; id: string }) {
  return (
    <>
      <Path d={`M${x - RX} ${y}v${SIDE_H}a${RX} ${RY} 0 0 0 ${RX * 2} 0v-${SIDE_H}z`} fill={`url(#${id}-side)`} />
      <Ellipse cx={x} cy={y} rx={RX} ry={RY} fill={`url(#${id}-top)`} />
    </>
  );
}

/** Money that grows: one coin, a few, a pile. A picture, not a chart of anything. */
export function CoinStacks({ height = 28 }: { height?: number }) {
  const id = useId().replace(/\W/g, '');
  return (
    <Svg width={(height * 62) / 36} height={height} viewBox="0 0 62 36" accessible={false}>
      <Metal id={id} />
      {STACKS.map(([x, n]) => (
        <Fragment key={x}>
          {Array.from({ length: n }, (_, k) => (
            <Coin key={k} id={id} x={x} y={32.3 - (k + 1) * COIN + 0.7} />
          ))}
        </Fragment>
      ))}
    </Svg>
  );
}
