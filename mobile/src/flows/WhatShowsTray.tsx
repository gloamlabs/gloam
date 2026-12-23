import { useState } from 'react';
import { Linking, View } from 'react-native';

import { Press } from '@/components/Press';
import { Segmented } from '@/components/Segmented';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { WHAT_SHOWS, type Where } from '@/data/whatShows';
import { useChains } from '@/money/chains/ChainsProvider';
import { usePalette } from '@/theme';

/** Settings, How privacy works: what each action shows on the chain, and what it hides. */
export function WhatShowsTray({ onClose, start = 'vaults' }: { onClose: () => void; start?: Where }) {
  const p = usePalette();
  const { open } = useChains();
  const shown = (Object.keys(WHAT_SHOWS) as Where[]).filter((w) => w === 'vaults' || open.includes(w));
  const [where, setWhere] = useState<Where>(shown.includes(start) ? start : 'vaults');
  const { rows, note } = WHAT_SHOWS[where];
  return (
    <Tray title="What the chain shows" stepKey="what-shows" onClose={onClose}>
      <View style={{ paddingTop: 18, gap: 18 }}>
        <Segmented value={where} onChange={setWhere} options={shown.map((value) => ({ value, label: WHAT_SHOWS[value].label }))} />
        <View>
          {rows.map((r, i) => (
            <View
              key={`${where}-${r.action}`}
              accessible
              accessibilityLabel={`${r.action}. ${r.public ? `Public: ${r.public}. ` : ''}${r.hidden ? `Hidden: ${r.hidden}.` : ''}`}
              style={{ paddingVertical: 12, gap: 4, borderTopWidth: i ? 1 : 0, borderTopColor: p.line }}>
              <T size={16} weight="medium">
                {r.action}
              </T>
              {r.public ? <Line label="Public" text={r.public} /> : null}
              {r.hidden ? <Line label="Hidden" text={r.hidden} sealed /> : null}
            </View>
          ))}
        </View>
        <T size={13} tone="soft">
          {note}
        </T>
        <Press haptic="select" hitSlop={8} accessibilityRole="link" onPress={() => void Linking.openURL('https://gloam.trade/docs/privacy-model')} style={{ alignSelf: 'center', paddingVertical: 6 }}>
          <T size={14} weight="medium">
            Read more
          </T>
        </Press>
      </View>
    </Tray>
  );
}

function Line({ label, text, sealed }: { label: string; text: string; sealed?: boolean }) {
  return (
    <View style={{ flexDirection: 'row', gap: 12 }}>
      <T size={14} tone={sealed ? 'seal' : 'faint'} style={{ width: 52 }}>
        {label}
      </T>
      <T size={14} tone="soft" style={{ flex: 1 }}>
        {text}
      </T>
    </View>
  );
}
