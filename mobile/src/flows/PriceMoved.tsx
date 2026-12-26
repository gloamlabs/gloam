import { View } from 'react-native';

import { Button } from '@/components/Button';
import { Fact } from '@/components/Facts';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';

/**
 * DESIGN ONLY, until buying is open. The price went against someone while they were
 * confirming: it stops, shows both amounts, and asks. Only app/dev-flows opens it.
 */
export function PriceMoved({ coin, saw, now, onAccept, onClose }: { coin: string; saw: string; now: string; onAccept: () => void; onClose: () => void }) {
  return (
    <Tray title="The price moved" stepKey="moved" onClose={onClose}>
      <T size={14} tone="soft">
        {`${coin} went up while you were confirming. Nothing was bought yet.`}
      </T>
      <View style={{ marginTop: 10, marginBottom: 14 }}>
        <Fact first label="You saw" value={saw} />
        <Fact label="You’d get now" value={now} />
      </View>
      <View style={{ gap: 4 }}>
        <Button label="Buy at the new price" large onPress={onAccept} />
        <Button label="Not now" kind="quiet" onPress={onClose} />
      </View>
    </Tray>
  );
}
