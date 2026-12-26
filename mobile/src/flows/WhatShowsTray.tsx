import { useState } from 'react';
import { Linking, ScrollView, useWindowDimensions, View } from 'react-native';

import { Icon } from '@/components/Icon';
import { Lead } from '@/components/Lead';
import { Press } from '@/components/Press';
import { RibGlass } from '@/components/RibGlass';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { WordTabs } from '@/components/WordTabs';
import { WHAT_SHOWS, type Shows, type Where } from '@/data/whatShows';
import { useChains } from '@/money/chains/ChainsProvider';
import { MARGIN, usePalette } from '@/theme';

/** You, What others see: each kind of payment as the glass it goes behind, and the part that stays in front. */
export function WhatShowsTray({ onClose, start = 'vaults' }: { onClose: () => void; start?: Where }) {
  const p = usePalette();
  const { open } = useChains();
  const shown = (Object.keys(WHAT_SHOWS) as Where[]).filter((w) => w === 'vaults' || open.includes(w));
  const [where, setWhere] = useState<Where>(shown.includes(start) ? start : 'vaults');
  const { rows, note } = WHAT_SHOWS[where];
  return (
    <Tray page title="What others see" stepKey="what-shows" onClose={onClose}>
      <Lead title={'What is behind\nthe glass is yours'} sub="What stands in front of it, anyone can read." />
      {shown.length > 1 ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, marginHorizontal: -MARGIN }} contentContainerStyle={{ paddingHorizontal: MARGIN }}>
          <WordTabs value={where} onChange={setWhere} options={shown.map((value) => ({ value, label: WHAT_SHOWS[value].label }))} />
        </ScrollView>
      ) : null}
      <View style={{ gap: 26, marginTop: 10 }}>
        {rows.map((r) => (
          <Pane key={`${where}-${r.action}`} of={r} />
        ))}
      </View>
      <T size={13} tone="soft" style={{ marginTop: 26 }}>
        {note}
      </T>
      <Press haptic="select" accessibilityRole="link" onPress={() => void Linking.openURL('https://gloam.trade/docs/privacy-model')} style={{ alignSelf: 'flex-start', minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <T size={14} weight="medium">
          Read more
        </T>
        <Icon name="external" size={14} color={p.textSoft} />
      </Press>
    </Tray>
  );
}

function Pane({ of: r }: { of: Shows }) {
  const p = usePalette();
  const width = useWindowDimensions().width - MARGIN * 2;
  const height = r.public ? 92 : 64;
  return (
    <View accessible accessibilityLabel={`${r.action}. ${r.public ? `Public: ${r.public}. ` : ''}${r.hidden ? `Hidden: ${r.hidden}.` : ''}`} style={{ gap: 10 }}>
      <T size={15} weight="medium">
        {r.action}
      </T>
      <View style={{ height, borderRadius: 20, backgroundColor: p.surface }}>
        {/* No glass where nothing is hidden. */}
        {r.hidden ? <RibGlass width={width} height={height} corner={20} /> : null}
        {r.public ? (
          <View style={{ position: 'absolute', left: 8, right: 8, bottom: 8, minHeight: 44, borderRadius: 13, paddingHorizontal: 14, paddingVertical: 8, justifyContent: 'center', backgroundColor: p.bg }}>
            <T size={14} weight="medium">
              {r.public}
            </T>
          </View>
        ) : null}
      </View>
      <T size={13} tone="soft">
        {r.hidden ? `Hidden: ${r.hidden.charAt(0).toLowerCase()}${r.hidden.slice(1)}` : 'All of this is public.'}
      </T>
    </View>
  );
}
