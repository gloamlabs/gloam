import { View } from 'react-native';

import { TypedAmount } from '@/components/Keypad';
import { Skeleton } from '@/components/Loaders';

/** The amount page while the balance is read: the same page, still empty, so nothing jumps when it lands. */
export function AmountSkeleton() {
  return (
    <View style={{ paddingTop: 22 }} accessible accessibilityLabel="Reading your balance" accessibilityRole="progressbar">
      <TypedAmount value="0" shakeKey={0} left />
      <Skeleton width={150} height={14} radius={7} style={{ marginTop: 9 }} />
      <Skeleton width="100%" height={129} radius={20} style={{ marginTop: 27 }} />
    </View>
  );
}
