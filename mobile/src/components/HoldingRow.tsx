import { Image } from 'expo-image';
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

/** A coin and what is held of it: its logo (and its network's), its name, and an amount or anything else on the right. */
export function HoldingRow({ logo, picture, badge, name, sub, right, spoken, on, onPress }: { logo?: number; /** In place of the logo. */ picture?: ReactNode; badge?: number; name: string; sub?: string; right: ReactNode; spoken?: string; /** Picked: its lines are the ones in ink above. */ on?: boolean; onPress?: () => void }) {
  const p = usePalette();
  return (
    <Press
      haptic="select"
      scaleTo={0.985}
      disabled={!onPress}
      onPress={onPress}
      accessible
      accessibilityLabel={spoken ? [name, sub, spoken].filter(Boolean).join(', ') : undefined}
      accessibilityState={{ selected: !!on }}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64 }}>
      <View>
        {picture ? (
          picture
        ) : logo ? (
          <Image source={logo} style={{ width: 40, height: 40, borderRadius: 20 }} />
        ) : (
          <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
            <T size={12} weight="medium">
              {name.slice(0, 4)}
            </T>
          </View>
        )}
        {badge ? <Image source={badge} style={{ position: 'absolute', right: -3, bottom: -3, width: 17, height: 17, borderRadius: 6, borderWidth: 2, borderColor: p.bg }} /> : null}
      </View>
      <View style={{ flex: 1 }}>
        <T size={15} weight="medium" numberOfLines={1}>
          {name}
        </T>
        {sub ? (
          <T size={13} tone="soft" numberOfLines={1}>
            {sub}
          </T>
        ) : null}
      </View>
      {right}
    </Press>
  );
}
