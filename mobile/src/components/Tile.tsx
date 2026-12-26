import { Image } from 'expo-image';
import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

/** Real logos, overlapping, on a tile. Never an icon in a box. */
export function Pictures({ list, size = 30, square }: { list: readonly number[]; size?: number; square?: boolean }) {
  const p = usePalette();
  return (
    <View style={{ flexDirection: 'row', height: size + 4 }}>
      {list.map((source, i) => (
        <View key={i} style={{ width: size + 4, height: size + 4, borderRadius: square ? size * 0.36 : size, backgroundColor: p.surface, marginLeft: i === 0 ? -2 : -12, alignItems: 'center', justifyContent: 'center' }}>
          <Image source={source} style={{ width: size, height: size, borderRadius: square ? size * 0.3 : size / 2 }} />
        </View>
      ))}
    </View>
  );
}

/** One part of your money, or one choice: a picture, what it is, and what it says now. */
export function Tile({ picture, label, value, onPress, hint }: { picture: ReactNode; label: string; value: string; onPress: () => void; hint?: string }) {
  const p = usePalette();
  return (
    <Press
      haptic="select"
      scaleTo={0.98}
      onPress={onPress}
      accessibilityLabel={`${label}, ${value}`}
      accessibilityHint={hint}
      style={{ flex: 1, minHeight: 132, borderRadius: 26, borderCurve: 'continuous', backgroundColor: p.surface, padding: 18, justifyContent: 'space-between', gap: 20 }}>
      <View>{picture}</View>
      <View>
        <T size={13} weight="medium" tone="soft" numberOfLines={1}>
          {label}
        </T>
        <T size={16} weight="medium" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
          {value}
        </T>
      </View>
    </Press>
  );
}

/** Something Home has to say, one plain sentence and what it leads to. */
export function Notice({ title, sub, onPress, announce }: { title: string; sub?: string; onPress: () => void; /** Read out when it appears. */ announce?: boolean }) {
  const p = usePalette();
  return (
    <Press
      haptic="select"
      scaleTo={0.985}
      onPress={onPress}
      accessibilityLabel={sub ? `${title}. ${sub}` : title}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 16, paddingLeft: 18, paddingRight: 16, borderRadius: 28, borderCurve: 'continuous', backgroundColor: p.surface }}>
      <View style={{ flex: 1, gap: 1 }}>
        <T size={15} weight="medium" announce={announce}>
          {title}
        </T>
        {sub ? (
          <T size={13} tone="soft">
            {sub}
          </T>
        ) : null}
      </View>
      <Icon name="chevron" size={17} color={p.textSoft} />
    </Press>
  );
}

/** A way to begin, in a list of them: a line of its own, set apart by a hair. */
export function Way({ title, sub, onPress, first }: { title: string; sub?: string; onPress: () => void; first?: boolean }) {
  const p = usePalette();
  return (
    <Press
      haptic="select"
      scaleTo={0.985}
      onPress={onPress}
      accessibilityLabel={sub ? `${title}. ${sub}` : title}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 56, paddingVertical: 15, borderTopWidth: first ? 0 : 1, borderTopColor: p.line }}>
      <View style={{ flex: 1, gap: 1 }}>
        <T size={15} weight="medium">
          {title}
        </T>
        {sub ? (
          <T size={13} tone="soft">
            {sub}
          </T>
        ) : null}
      </View>
      <Icon name="chevron" size={17} color={p.textSoft} />
    </Press>
  );
}
