import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { T } from '@/components/T';
import { useChains } from '@/money/chains/ChainsProvider';

/**
 * Stellar: accept payments that wait (one, or all of an account's, one after the other).
 * It goes on if the sheet closes; opened again, it shows what is still under way.
 */
export function AcceptPayment({ account, payments, label = 'Accept' }: { account: string; payments: readonly string[]; label?: string }) {
  const { accept, accepting } = useChains();
  const [asked, setAsked] = useState(false);
  const [done, setDone] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const busy = asked || payments.some((x) => accepting.includes(x));

  const run = async () => {
    if (busy) return;
    setAsked(true);
    setProblem(null);
    try {
      for (const x of payments) await accept(account, x);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setDone(true);
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setAsked(false);
    }
  };

  if (done) {
    return (
      <T size={14} tone="seal" announce style={{ textAlign: 'center', paddingVertical: 8 }}>
        Accepted. It’s in your private balance.
      </T>
    );
  }
  return (
    <View style={{ gap: 8 }}>
      <Button label={busy ? 'Accepting' : label} icon="seal" busy={busy} onPress={() => void run()} />
      {problem ? (
        <T size={13} tone="danger" announce style={{ textAlign: 'center' }}>
          {problem}
        </T>
      ) : null}
    </View>
  );
}
