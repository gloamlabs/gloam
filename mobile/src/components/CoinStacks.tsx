import { Fragment } from 'react';
import Svg, { Defs, Ellipse, LinearGradient, Path, Stop } from 'react-native-svg';

import { useTheme } from '@/theme';

const RX = 9.5;
const RY = 3.4;
const COIN = 4.6;
/** Each stack's middle, and its coins. */
const STACKS = [
  [9.5, 1],
  [31, 3],
  [52.5, 6],
] as const;

const TOP = { light: ['#DDF0E4', '#B4D8C1', '#86BC9C'], dark: ['#8FD3AC', '#5FAE84', '#3E8562'] };
const SIDE = { light: ['#9CCBAF', '#6FAE8A', '#3F8562'], dark: ['#4C9A72', '#3A7D5B', '#24543C'] };

/** Money that grows: one coin, a few, a pile, in the glass's green. A picture, not a chart of anything. */
export function CoinStacks({ height = 28 }: { height?: number }) {
  const { scheme } = useTheme();
  const c = scheme === 'dark' ? 'dark' : 'light';
  return (
    <Svg width={(height * 62) / 36} height={height} viewBox="0 0 62 36" accessible={false}>
      <Defs>
        {(['top', 'side'] as const).map((k) => (
          <LinearGradient key={k} id={`coin-${k}`} x1="0" y1="0" x2="1" y2="0">
            {(k === 'top' ? TOP : SIDE)[c].map((color, i) => (
              <Stop key={color} offset={i / 2} stopColor={color} />
            ))}
          </LinearGradient>
        ))}
      </Defs>
      {STACKS.map(([x, n]) => (
        <Fragment key={x}>
          {Array.from({ length: n }, (_, k) => {
            const y = 32.3 - (k + 1) * COIN + 0.7;
            return (
              <Fragment key={k}>
                <Path d={`M${x - RX} ${y}v${COIN - 0.7}a${RX} ${RY} 0 0 0 ${RX * 2} 0v-${COIN - 0.7}z`} fill="url(#coin-side)" />
                <Ellipse cx={x} cy={y} rx={RX} ry={RY} fill="url(#coin-top)" />
              </Fragment>
            );
          })}
        </Fragment>
      ))}
    </Svg>
  );
}
