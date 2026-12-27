import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';

import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { usePalette } from '@/theme';

/** An address in full on a quiet card. Tap it and it is copied. */
export function CopyLine({ text, spoken }: { text: string; spoken: string }) {
  const p = usePalette();
  const [copied, setCopied] = useState(false);
  return (
    <Press
      haptic="select"
      onPress={async () => {
        await Clipboard.setStringAsync(text);
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
      accessibilityLabel={copied ? 'Copied' : spoken}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14, borderRadius: 20, backgroundColor: p.surface }}>
      <T size={14} style={{ flex: 1 }}>
        {text}
      </T>
      <T size={14} weight="medium">
        {copied ? 'Copied' : 'Copy'}
      </T>
    </Press>
  );
}
