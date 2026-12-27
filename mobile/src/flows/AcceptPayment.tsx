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
export function AcceptPayment({ account, payments, label = 'Accept', large, onDone }: { account: string; payments: readonly string[]; label?: string; /** At the foot of a page. */ large?: boolean; /** Says it itself, in place of the line here. */ onDone?: () => void }) {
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
      onDone?.();
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setAsked(false);
    }
  };

  if (done) {
    return (
      <T size={14} announce style={{ paddingVertical: 8 }}>
        Accepted. It’s in your private balance.
      </T>
    );
  }
  return (
    <View style={{ gap: large ? 12 : 8 }}>
      {problem ? (
        <T size={large ? 14 : 13} tone="danger" announce>
          {problem}
        </T>
      ) : null}
      <Button label={busy ? 'Accepting' : label} large={large} busy={busy} onPress={() => void run()} />
    </View>
  );
}
