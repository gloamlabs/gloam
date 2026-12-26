import { View } from 'react-native';

import { Press } from '@/components/Press';
import { usePalette } from '@/theme';

export const DIAL = 41;

/** The browser preview's stand-in: the same lines, tapped instead of dragged. */
export function Dial({ value, onChange, width }: { value: number; onChange: (v: number) => void; width: number; says: string }) {
  const p = usePalette();
  const at = Math.round(value * (DIAL - 1));
  return (
    <View style={{ width, height: 84, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }}>
      {Array.from({ length: DIAL }, (_, i) => (
        <Press key={i} haptic="none" onPress={() => onChange(i / (DIAL - 1))} style={{ height: 84, justifyContent: 'flex-end' }}>
          <View style={{ width: 2, height: i === at ? 50 : 38, backgroundColor: i <= at ? p.ink : p.bar }} />
        </Press>
      ))}
    </View>
  );
}
