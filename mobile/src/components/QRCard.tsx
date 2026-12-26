import type { ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { Press } from '@/components/Press';
import { QR } from '@/components/QR';
import { MARGIN, usePalette } from '@/theme';

/** The side of the code on this screen: as wide as the page allows, less on a short phone. */
export function useQRSide(share = 0.36) {
  const { width, height } = useWindowDimensions();
  return Math.round(Math.min(width - MARGIN * 2 - 72, height * share));
}

/** A code to scan, as the page's main thing: margin to margin, always dark on white so every camera reads it. */
export function QRCard({ value, label, hint, onLongPress, children, share }: { value?: string; label: string; hint?: string; onLongPress?: () => void; /** Drawn instead of `value`: a denser code, or why there is none. */ children?: ReactNode; share?: number }) {
  const p = usePalette();
  const side = useQRSide(share);
  return (
    <Press
      haptic="none"
      scaleTo={0.985}
      disabled={!onLongPress}
      onLongPress={onLongPress}
      accessibilityRole="image"
      accessibilityLabel={label}
      accessibilityHint={hint}
      accessibilityActions={onLongPress ? [{ name: 'longpress', label: 'Copy the address' }] : undefined}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'longpress') onLongPress?.();
      }}
      style={{ marginTop: 8, paddingVertical: 32, borderRadius: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: p.line }}>
      {children ?? (value ? <QR value={value} size={side} ink="#0B0C0E" paper="#FFFFFF" /> : <View />)}
    </Press>
  );
}
