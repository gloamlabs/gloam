/**
 * Paste, in the app's own type and icon. The clipboard is read only when this is
 * pressed. iOS asks "Allow Paste" the first time something copied in another app
 * is read; Apple's own control skips that question, but its lettering and icon
 * can't be changed, and nothing may be drawn over it.
 */
import * as Clipboard from 'expo-clipboard';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

type Props = {
  onText: (text: string) => void;
  /** 'pill' sits inside a field; 'button' matches a secondary Button. */
  look?: 'pill' | 'button';
  /** What a button says is pasted. */
  label?: string;
  /** Fills its share of a row. Off when it has a line to itself. */
  flex?: boolean;
};

export function PasteButton({ onText, look = 'pill', label = 'Paste', flex = true }: Props) {
  const p = usePalette();
  const paste = async () => {
    const text = (await Clipboard.getStringAsync().catch(() => '')).trim();
    if (text) onText(text);
  };

  if (look === 'button') {
    return (
      <View style={flex ? { flex: 1 } : null}>
        <Button label={label} kind="secondary" icon="paste" onPress={() => void paste()} />
      </View>
    );
  }
  return (
    <Press
      haptic="select"
      hitSlop={8}
      onPress={() => void paste()}
      accessibilityLabel="Paste"
      style={{ height: 36, paddingLeft: 11, paddingRight: 14, borderRadius: 18, flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: p.bg }}>
      <Icon name="paste" size={16} color={p.text} />
      <T size={14} weight="medium">
        Paste
      </T>
    </Press>
  );
}
