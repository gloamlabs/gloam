import { View } from 'react-native';

import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

/** A choice made of plain words, the picked one in ink. No box round it: used right under what it changes. */
export function WordTabs<V extends string>({ options, value, onChange }: { options: readonly { value: V; label: string; spoken?: string }[]; value: V; onChange: (v: V) => void }) {
  const p = usePalette();
  return (
    <View accessibilityRole="tablist" style={{ height: 44, flexDirection: 'row', marginLeft: -10 }}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Press key={o.value} haptic="select" onPress={() => onChange(o.value)} accessibilityRole="tab" accessibilityLabel={o.spoken ?? o.label} accessibilityState={{ selected: on }} style={{ height: 44, paddingHorizontal: 10, justifyContent: 'center' }}>
            <T size={13} weight="medium" style={{ color: on ? p.text : p.textSoft }}>
              {o.label}
            </T>
          </Press>
        );
      })}
    </View>
  );
}
