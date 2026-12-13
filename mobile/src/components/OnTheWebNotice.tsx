import { Linking, View } from 'react-native';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { T } from '@/components/T';
import { WEB_APP_URL } from '@/money/pq';
import { usePalette } from '@/theme';

/**
 * A step the phone can't do yet because it needs a post-quantum proof
 * (src/money/pq.ts): what it is, in plain words, and the way to gloam.trade.
 */
export function OnTheWebNotice({ title, sub, button = 'Open gloam.trade' }: { title: string; sub: string; button?: string }) {
  const p = usePalette();
  return (
    <View style={{ marginTop: 14, gap: 14 }}>
      <View style={{ flexDirection: 'row', gap: 12, padding: 16, borderRadius: 20, backgroundColor: p.surface }}>
        <View style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: p.surfaceRaised, alignItems: 'center', justifyContent: 'center' }}>
          <Icon name="globe" size={18} color={p.text} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <T size={16} weight="medium">
            {title}
          </T>
          <T size={14} tone="soft">
            {sub}
          </T>
        </View>
      </View>
      <Button label={button} kind="secondary" icon="globe" onPress={() => void Linking.openURL(WEB_APP_URL)} />
    </View>
  );
}
