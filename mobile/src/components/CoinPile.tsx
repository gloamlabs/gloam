import { useId } from 'react';
import { View } from 'react-native';
import Animated, { Easing, FadeOut, useReducedMotion, withTiming } from 'react-native-reanimated';
import Svg from 'react-native-svg';

import { Coin, COIN, Metal, RX, RY, SIDE_H } from '@/components/CoinStacks';

const land = Easing.bezier(0.3, 1.25, 0.5, 1);

const drop = () => {
  'worklet';
  return {
    initialValues: { opacity: 0, transform: [{ translateY: -26 }] },
    animations: { opacity: withTiming(1, { duration: 120 }), transform: [{ translateY: withTiming(0, { duration: 260, easing: land }) }] },
  };
};

/** Coins in one pile, for the Earn page: each drops onto it as more is chosen, and lifts off as less is. */
export function CoinPile({ coins, room, width = 72 }: { coins: number; /** Coins the pile has room for. */ room: number; width?: number }) {
  const id = useId().replace(/\W/g, '');
  const still = useReducedMotion();
  const k = width / (RX * 2);
  const step = COIN * k;
  const tall = (RY * 2 + SIDE_H) * k;
  return (
    <View pointerEvents="none" accessible={false} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ width, height: tall + (room - 1) * step }}>
      {Array.from({ length: coins }, (_, i) => (
        <Animated.View key={i} entering={still ? undefined : drop} exiting={still ? undefined : FadeOut.duration(110)} style={{ position: 'absolute', left: 0, bottom: i * step }}>
          <Svg width={width} height={tall} viewBox={`0 0 ${RX * 2} ${RY * 2 + SIDE_H}`}>
            <Metal id={`${id}${i}`} />
            <Coin id={`${id}${i}`} x={RX} y={RY} />
          </Svg>
        </Animated.View>
      ))}
    </View>
  );
}
