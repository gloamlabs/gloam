/**
 * Money held after a buy or sale that didn't go through, taken out to the account's own
 * wallet: for when the vault has no room to take it back. It is public there, so the page
 * says so before the slide. Sending happens only with MONEY_SEND_LIVE on.
 */
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { View } from 'react-native';

import { EndPage } from '@/components/EndPage';
import { Fact } from '@/components/Facts';
import { NotConfirmed } from '@/components/NotConfirmed';
import { OthersSee } from '@/components/OthersSee';
import { ReviewPage } from '@/components/ReviewPage';
import { SlideToConfirm } from '@/components/Slide';
import type { TakeLook } from '@/flows/TakeBackPage';
import { notConfirmed } from '@/money/landing';
import { useMoney } from '@/money/MoneyProvider';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

export function TakeOutPage({ moveId, network, look, onClose, onBack }: { moveId: string; network: string; look: TakeLook; onClose: () => void; onBack: () => void }) {
  const { takeOut, depositAddress } = useMoney();
  const { prefs } = useSession();
  const [phase, setPhase] = useState<'ready' | 'sending' | 'unsure'>('ready');
  const [got, setGot] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [denied, setDenied] = useState(0);
  // Goes up when it fails, so the slider comes back to the start.
  const [tries, setTries] = useState(0);
  const wallet = depositAddress ? short(depositAddress) : 'your wallet';

  const send = async () => {
    if (prefs.faceId && !(await confirmWithBiometrics('Take this money out'))) {
      setDenied((d) => d + 1);
      return;
    }
    if (!takeOut) return;
    setDenied(0);
    setProblem(null);
    setPhase('sending');
    try {
      const out = await takeOut(moveId);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setGot(`${out.amount} ${out.symbol}`);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
      setTries((n) => n + 1);
      setPhase(notConfirmed(e) ? 'unsure' : 'ready');
    }
  };

  if (got) return <EndPage front={look.front} landed big title={got} sub={`In your own wallet on ${network}`} onClose={onClose} />;
  if (phase === 'unsure') return <NotConfirmed text={problem} onClose={onClose} />;
  return (
    <ReviewPage
      title="Take it out"
      stepKey="take-out"
      onClose={onClose}
      onBack={onBack}
      locked={phase === 'sending'}
      picture={look.picture}
      amount={look.amount}
      sub="About what arrives, from a trade that didn’t go through"
      problem={problem}
      denied={denied}
      action={<SlideToConfirm key={`${denied}-${tries}`} label="Slide to take it out" working={phase === 'sending' ? 'Taking it out' : undefined} onDone={() => void send()} />}>
      <OthersSee front={`${look.amount} to ${wallet}`} says="This part is public: anyone can see it reach your wallet. The rest of your balance stays private." />
      <View>
        <Fact first label="Goes to" value={`Your wallet, ${wallet}`} />
        <Fact label="Network" value={network} />
      </View>
    </ReviewPage>
  );
}
