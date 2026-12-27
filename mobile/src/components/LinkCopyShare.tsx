/**
 * A claim link shown for copying and sharing: the link on one line, then Copy
 * and Share. Whoever holds the link can claim the money in it, so it is shown
 * only where the sender asked for it.
 */
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Share, View } from 'react-native';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

export function LinkCopyShare({ link, bare }: { link: string; /** The link itself is shown already: only the two buttons. */ bare?: boolean }) {
  const p = usePalette();
  const [copied, setCopied] = useState(false);
  return (
    <View style={{ gap: 10 }}>
      {bare ? null : (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 16, backgroundColor: p.surface }}>
          <Icon name="link" size={18} color={p.textSoft} />
          <T size={14} tone="soft" numberOfLines={1} style={{ flex: 1 }}>
            {link.replace('https://', '')}
          </T>
        </View>
      )}
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <Button
          label={copied ? 'Copied' : 'Copy'}
          kind="secondary"
          icon={copied ? 'check' : 'copy'}
          flex
          onPress={async () => {
            await Clipboard.setStringAsync(link);
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            setCopied(true);
          }}
        />
        <Button label="Share" icon="share" flex onPress={() => Share.share({ message: link }).catch(() => {})} />
      </View>
    </View>
  );
}
