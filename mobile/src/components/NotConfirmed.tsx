import { View } from 'react-native';

import { Button } from '@/components/Button';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';

/**
 * Where a sheet ends when something was sent, or may have been, and nothing says
 * yet how it went. It is not a failure, and there is nothing to slide again: a
 * second try could pay twice.
 */
export function NotConfirmed({ text, onClose }: { text: string | null; onClose: () => void }) {
  return (
    <Tray bare stepKey="unsure" onClose={onClose}>
      <View style={{ alignItems: 'center', paddingTop: 18, gap: 10 }}>
        <T size={20} weight="bold">
          Not confirmed yet
        </T>
        <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }} announce>
          {text ?? 'It may still go through. Check your balance in a few minutes before you try again.'}
        </T>
      </View>
      <View style={{ marginTop: 20 }}>
        <Button label="Done" onPress={onClose} />
      </View>
    </Tray>
  );
}
