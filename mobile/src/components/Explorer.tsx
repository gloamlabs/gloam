import { Linking } from 'react-native';

import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

/** The way out to a block explorer: small, under what it is about. */
export function Explorer({ url }: { url: string }) {
  const p = usePalette();
  return (
    <Press haptic="select" onPress={() => void Linking.openURL(url)} accessibilityRole="link" style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44, marginTop: 6 }}>
      <T size={14} weight="medium">
        View on the explorer
      </T>
      <Icon name="external" size={14} color={p.textSoft} />
    </Press>
  );
}
