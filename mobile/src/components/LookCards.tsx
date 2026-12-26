import { useState } from 'react';
import { View } from 'react-native';

import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { PALETTES, usePalette, type Appearance, type Palette } from '@/theme';

const LOOKS: { value: Appearance; label: string }[] = [
  { value: 'system', label: 'Matches phone' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];
const BARS = [10, 14, 12, 18, 16, 22, 20, 26, 24, 30, 28, 34];

/** Home, very small, in one palette: the balance, its lines, four tiles. */
function Mini({ of, width, height }: { of: Palette; width: number; height: number }) {
  const m = Math.round(width * 0.12);
  return (
    <View style={{ width, height, backgroundColor: of.bg, paddingHorizontal: m, paddingTop: Math.round(height * 0.13) }}>
      <View style={{ width: '58%', height: 9, borderRadius: 3, backgroundColor: of.ink }} />
      <View style={{ height: 34, marginTop: 14, flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }}>
        {BARS.map((h, i) => (
          <View key={i} style={{ width: 2, height: h, borderRadius: 1, backgroundColor: i === BARS.length - 1 ? of.ink : of.bar }} />
        ))}
      </View>
      <View style={{ marginTop: 14, flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
        {[0, 1, 2, 3].map((i) => (
          <View key={i} style={{ width: (width - m * 2 - 5) / 2, height: Math.round(height * 0.16), borderRadius: 6, backgroundColor: i === 1 ? of.sealSoft : of.surface }} />
        ))}
      </View>
    </View>
  );
}

/** The app as it looks each way, to pick by looking rather than by name. */
export function LookCards({ value, onPick }: { value: Appearance; onPick: (v: Appearance) => void }) {
  const p = usePalette();
  const [w, setW] = useState(0);
  const card = Math.floor((w - 24) / 3);
  const inner = card - 4;
  const tall = Math.round(inner * 1.86);
  return (
    <View onLayout={(e) => setW(e.nativeEvent.layout.width)} style={{ flexDirection: 'row', gap: 12, minHeight: 200 }}>
      {w > 0
        ? LOOKS.map((l) => {
            const on = l.value === value;
            return (
              <Press key={l.value} haptic="select" onPress={() => onPick(l.value)} accessibilityLabel={l.label} accessibilityState={{ selected: on }} style={{ width: card, gap: 10 }}>
                <View style={{ borderRadius: 20, borderWidth: 2, borderColor: on ? p.ink : p.line, overflow: 'hidden' }}>
                  {l.value === 'system' ? (
                    <View style={{ width: inner, height: tall }}>
                      <Mini of={PALETTES.light} width={inner} height={tall} />
                      {/* The right half of the same screen, dark. */}
                      <View style={{ position: 'absolute', right: 0, top: 0, bottom: 0, width: inner / 2, overflow: 'hidden' }}>
                        <View style={{ position: 'absolute', right: 0, top: 0 }}>
                          <Mini of={PALETTES.dark} width={inner} height={tall} />
                        </View>
                      </View>
                    </View>
                  ) : (
                    <Mini of={PALETTES[l.value]} width={inner} height={tall} />
                  )}
                </View>
                <T size={13} weight="medium" tone={on ? undefined : 'soft'} style={{ textAlign: 'center' }}>
                  {l.label}
                </T>
              </Press>
            );
          })
        : null}
    </View>
  );
}
