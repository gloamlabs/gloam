import type { ReactNode } from 'react';
import { View } from 'react-native';

import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

/** One plain fact: its name on the left, what it is on the right. Rows share one hairline between them. */
export function Fact({ label, value, first, onPress, hint, tone }: { label: string; value: ReactNode; first?: boolean; onPress?: () => void; hint?: string; /** `danger`: this one stops it. */ tone?: 'danger' }) {
  const p = usePalette();
  const row = { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 16, minHeight: 50, paddingVertical: 12, borderTopWidth: first ? 0 : 1, borderTopColor: p.line } as const;
  const words = (
    <>
      <T size={14} tone="soft">
        {label}
      </T>
      <View style={{ flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        {typeof value === 'string' ? (
          <T size={14} weight="medium" tone={tone} style={{ flexShrink: 1, textAlign: 'right' }}>
            {value}
          </T>
        ) : (
          value
        )}
        {onPress ? <Icon name="chevron" size={15} color={p.textSoft} /> : null}
      </View>
    </>
  );
  if (!onPress) return <View style={row}>{words}</View>;
  return (
    <Press haptic="select" scaleTo={0.985} onPress={onPress} accessibilityLabel={typeof value === 'string' && value ? `${label}, ${value}` : label} accessibilityHint={hint} style={row}>
      {words}
    </Press>
  );
}
