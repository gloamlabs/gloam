import { Image } from 'expo-image';
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Icon, type IconName } from '@/components/Icon';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

/** The choices that go with an amount, on one quiet card: which money, who gets it, where it lands. */
export function Picks({ children }: { children: ReactNode }) {
  const p = usePalette();
  return <View style={{ borderRadius: 20, backgroundColor: p.surface, paddingHorizontal: 16 }}>{children}</View>;
}

export function Pick({
  picture,
  title,
  sub,
  spoken,
  hint = 'Changes it',
  onPress,
  right,
  first,
  chosen,
}: {
  picture: ReactNode;
  title: string;
  sub?: string;
  spoken: string;
  /** What pressing it does, when it is not a choice to change. */
  hint?: string;
  onPress?: () => void;
  /** Its own button beside the choice (Scan a code), or a word. */
  right?: ReactNode;
  first?: boolean;
  /** In a list of choices: this is the one. */
  chosen?: boolean;
}) {
  const p = usePalette();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, borderTopWidth: first ? 0 : 1, borderTopColor: p.line }}>
      <Press
        haptic="select"
        scaleTo={0.985}
        disabled={!onPress}
        onPress={onPress}
        accessibilityLabel={spoken}
        accessibilityHint={onPress && chosen === undefined ? hint : undefined}
        accessibilityState={{ selected: chosen }}
        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 64 }}>
        {picture}
        <View style={{ flex: 1 }}>
          <T size={15} weight="medium" numberOfLines={1}>
            {title}
          </T>
          {sub ? (
            <T size={13} tone="soft" numberOfLines={1}>
              {sub}
            </T>
          ) : null}
        </View>
        {onPress && !right && chosen === undefined ? <Icon name="chevron" size={16} color={p.textSoft} /> : null}
        {chosen ? <Icon name="check" size={18} color={p.text} /> : null}
      </Press>
      {right}
    </View>
  );
}

/** A coin with the network it is on, as one picture (a network's own coin is already that). `on`: the colour behind it, for the ring round the badge. */
export function CoinOn({ logo, badge, size = 36, on }: { logo?: number; badge?: number; size?: number; on?: string }) {
  const p = usePalette();
  const small = Math.round(size * 0.44);
  return (
    <View>
      {logo ? <Image source={logo} style={{ width: size, height: size, borderRadius: size / 2 }} /> : <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: p.line }} />}
      {badge && badge !== logo ? <Image source={badge} style={{ position: 'absolute', right: -3, bottom: -3, width: small, height: small, borderRadius: small * 0.32, borderWidth: 2, borderColor: on ?? p.surface }} /> : null}
    </View>
  );
}

/** An icon where a choice has no picture of its own. */
export function PickIcon({ name, size = 36, on }: { name: IconName; size?: number; on?: string }) {
  const p = usePalette();
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: on ?? p.bg, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name={name} size={Math.round(size * 0.5)} color={p.text} />
    </View>
  );
}
