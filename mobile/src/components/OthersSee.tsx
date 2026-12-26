import type { ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';
import Animated, { FadeInDown } from 'react-native-reanimated';

import { RibGlass } from '@/components/RibGlass';
import { T } from '@/components/T';
import { ease, MARGIN, usePalette } from '@/theme';

/**
 * What a stranger looking at the chain gets from one payment, before it is made. The glass
 * holds what stays private; anything public sits on a strip in front of it, in plain words.
 */
export function OthersSee({ title = 'What others see', front, says, height = 128 }: { title?: string; /** The public part. Nothing in front when all of it is private. */ front?: ReactNode; says: string; height?: number }) {
  const p = usePalette();
  const width = useWindowDimensions().width - MARGIN * 2;
  return (
    <View style={{ gap: 12 }}>
      <T size={13} weight="medium">
        {title}
      </T>
      <View accessible accessibilityLabel={says} style={{ height }}>
        <RibGlass width={width} height={height} shapes={[{ text: 'someone $000.00', x: 'middle', y: front ? 40 : height / 2 + 10 }]} />
        {front ? (
          <Animated.View entering={FadeInDown.delay(620).duration(360).easing(ease)} style={{ position: 'absolute', left: 8, right: 8, bottom: 8, minHeight: 48, paddingVertical: 10, borderRadius: 15, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: p.bg }}>
            {typeof front === 'string' ? (
              <T size={14} weight="medium" numberOfLines={2} style={{ textAlign: 'center' }}>
                {front}
              </T>
            ) : (
              front
            )}
          </Animated.View>
        ) : null}
      </View>
      <T size={13} tone="soft">
        {says}
      </T>
    </View>
  );
}
