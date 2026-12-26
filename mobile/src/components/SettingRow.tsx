import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

/** One thing you can change: its name, how it stands now in one line, and its switch or the way in. */
export function SettingRow({ title, sub, right, onPress, first, away }: { title: string; sub?: string; right?: ReactNode; onPress?: () => void; first?: boolean; /** Opens outside the app. */ away?: boolean }) {
  const p = usePalette();
  const row = { flexDirection: 'row', alignItems: 'center', gap: 16, minHeight: 68, paddingVertical: 12, borderTopWidth: first ? 0 : 1, borderTopColor: p.line } as const;
  const words = (
    <>
      <View style={{ flex: 1, gap: 2 }}>
        <T size={16} weight="medium">
          {title}
        </T>
        {sub ? (
          <T size={13} tone="soft">
            {sub}
          </T>
        ) : null}
      </View>
      {right ?? (onPress ? <Icon name={away ? 'external' : 'chevron'} size={16} color={p.textSoft} /> : null)}
    </>
  );
  return onPress ? (
    <Press haptic="select" scaleTo={0.985} onPress={onPress} accessibilityRole={away ? 'link' : 'button'} accessibilityLabel={sub ? `${title}, ${sub}` : title} style={row}>
      {words}
    </Press>
  ) : (
    <View style={row}>{words}</View>
  );
}
