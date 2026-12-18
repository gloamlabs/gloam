import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { View } from 'react-native';
import { comparePublicAddress } from '@/lib/pairedDisplay';
import { useMoney } from '@/money/MoneyProvider';
import { Button } from './Button';
import { T } from './T';

const results = {
  match: 'Receive key matches. The phone wallet uses its own verified balance and history.',
  different: 'Different receive addresses. Keep using Receive on the web for this wallet.',
  unknown: 'This phone has no matching address format to check.',
  invalid: 'Copy the full public Gloam address from Receive on the web.',
  denied: 'Couldn’t paste. Check clipboard access.',
};

// Compare on demand. Never retain the clipboard or send the address to a service.
export function CheckAddress({ owner, onUsePhone }: { owner: string; onUsePhone: () => void }) {
  const money = useMoney();
  const [result, setResult] = useState<{ tag: string; outcome: keyof typeof results }>();
  const { receiveForms, receiveTag } = money;
  if (money.status !== 'ready' || money.depositAddress?.toLowerCase() !== owner || !receiveTag || !receiveForms) {
    return (
      <T tone="soft" size={14}>
        Open the phone wallet first to compare receive addresses.
      </T>
    );
  }
  async function compare() {
    if (!receiveForms || !receiveTag) return;
    try {
      const outcome = comparePublicAddress(receiveForms, await Clipboard.getStringAsync());
      setResult({ tag: receiveTag, outcome });
    } catch {
      setResult({ tag: receiveTag, outcome: 'denied' });
    }
  }
  return (
    <View style={{ gap: 10 }}>
      <T weight="medium">Compare receive addresses</T>
      <T tone="soft" size={14}>
        Copy your public Gloam address on the web and paste it here to check it on this phone.
      </T>
      <Button label="Paste and check" kind="secondary" onPress={compare} />
      {result?.tag === receiveTag && (
        <>
          <T announce size={14}>
            {results[result.outcome]}
          </T>
          {result.outcome === 'match' && !money.error && <Button label="View phone wallet" onPress={onUsePhone} />}
        </>
      )}
    </View>
  );
}
