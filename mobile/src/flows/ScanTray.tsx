import { useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { ScanView } from '@/components/Scan';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { keepIncoming } from '@/links/opened';
import { readScanned } from '@/money/scanned';

/**
 * The scanner on Home. A request or a claim link opens the way the same link does when it
 * is tapped; a Gloam address or @name goes into Send. A wallet address belongs in Cash out,
 * which reads the code itself, so that one naming another network is caught there.
 */
export function ScanTray({ onClose, onTo, onCashOut }: { onClose: () => void; onTo: (to: string) => void; onCashOut: () => void }) {
  const [said, setSaid] = useState<{ text: string; wallet?: boolean } | null>(null);
  const took = (code: string) => {
    const s = readScanned(code);
    if (s.kind === 'request' || s.kind === 'claim') {
      keepIncoming({ kind: s.kind, text: s.text });
      onClose();
    } else if (s.kind === 'to' && /^(@|gloamr)/.test(s.text)) onTo(s.text);
    else if (s.kind === 'to') setSaid({ text: 'That’s a wallet address. Money goes there with Cash out, and everyone can see it arrive.', wallet: true });
    else setSaid({ text: 'That code isn’t an address or a Gloam link.' });
  };
  return (
    <Tray title="Scan a code" stepKey={said ? 'said' : 'scan'} onClose={onClose}>
      {said ? (
        <View style={{ marginTop: 14, gap: 20 }}>
          <T size={16} tone="soft" announce>
            {said.text}
          </T>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button label="Scan again" kind="secondary" flex onPress={() => setSaid(null)} />
            {said.wallet ? <Button label="Cash out" flex onPress={onCashOut} /> : null}
          </View>
        </View>
      ) : (
        <ScanView hint="A Gloam address, an @name, a request or a claim link." onCode={took} />
      )}
    </Tray>
  );
}
