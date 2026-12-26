import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { PASSKEY_HOME } from '@/data/platform';
import Animated, { FadeIn } from 'react-native-reanimated';

import { Button } from '@/components/Button';
import { EndIcon, EndPage } from '@/components/EndPage';
import { Lead } from '@/components/Lead';
import { Pick, PickIcon } from '@/components/Picks';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { WorkPage } from '@/components/WorkPage';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

export const WORDS = ['orbit', 'linen', 'quiet', 'harbor', 'velvet', 'ember', 'cobalt', 'meadow', 'signal', 'pocket', 'lantern', 'thistle'];

type Way = 'passkey' | 'email' | 'phrase';
type Step = 'choose' | 'words' | 'saving' | 'saved';

/** Back up from home or settings: passkey, email or written words. */
export function BackupTray({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const { setBackedUp } = useSession();
  const [way, setWay] = useState<Way>('passkey');
  const [step, setStep] = useState<Step>('choose');

  useEffect(() => {
    if (step !== 'saving') return;
    const t = setTimeout(() => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setBackedUp(true);
      setStep('saved');
    }, 1800);
    return () => clearTimeout(t);
  }, [step, setBackedUp]);

  if (step === 'words') {
    return (
      <Tray
        page
        title="Recovery phrase"
        stepKey="words"
        onClose={onClose}
        onBack={() => setStep('choose')}
        footer={
          <Button
            label="I wrote them down"
            large
            onPress={() => {
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              setBackedUp(true);
              setStep('saved');
            }}
          />
        }>
        <Words />
      </Tray>
    );
  }

  if (step === 'saving') {
    return (
      <WorkPage onClose={onClose} stepKey="saving" label={way === 'passkey' ? 'Saving your passkey' : 'Sealing your backup'} note={way === 'passkey' ? `To your ${PASSKEY_HOME}` : 'Encrypted before it leaves this phone'} />
    );
  }

  if (step === 'saved') {
    return (
      <EndPage
        front={<EndIcon name="key" />}
        title="You're backed up"
        sub={way === 'passkey' ? 'Your passkey brings it all back' : way === 'email' ? 'Your email and passkey bring it back' : 'Your 12 words bring it all back'}
        onClose={onClose}
      />
    );
  }

  return (
    <Tray page title="Back up" stepKey="choose" onClose={onClose} footer={<Button label="Back up now" large onPress={() => setStep(way === 'phrase' ? 'words' : 'saving')} />}>
      <Lead title={'Lose the phone,\nkeep the money'} />
      <View>
        <Pick first picture={<PickIcon name="key" size={44} on={p.surface} />} title="Passkey" sub={`Saved to ${PASSKEY_HOME} on this phone`} spoken="Passkey, recommended" chosen={way === 'passkey'} onPress={() => setWay('passkey')} />
        <Pick picture={<PickIcon name="mail" size={44} on={p.surface} />} title="Email backup" sub="Encrypted, only you can open it" spoken="Email backup" chosen={way === 'email'} onPress={() => setWay('email')} />
        <Pick picture={<PickIcon name="words" size={44} on={p.surface} />} title="Recovery phrase" sub="12 words you write down" spoken="Recovery phrase" chosen={way === 'phrase'} onPress={() => setWay('phrase')} />
      </View>
    </Tray>
  );
}

/** The twelve words, in order. */
export function Words() {
  const p = usePalette();
  return (
    <View>
      <Lead title={'Write these down,\nin order'} sub="Anyone with them can take your money." />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 8, columnGap: 8 }}>
        {WORDS.map((w, i) => (
          <Animated.View key={w} entering={FadeIn.delay(i * 40)} accessible accessibilityLabel={`${i + 1}, ${w}`} style={{ width: '31.5%', flexDirection: 'row', gap: 6, alignItems: 'center', paddingVertical: 11, paddingHorizontal: 10, borderRadius: 14, backgroundColor: p.surface }}>
            <T size={12} tone="faint">
              {i + 1}
            </T>
            <T size={16} weight="medium">
              {w}
            </T>
          </Animated.View>
        ))}
      </View>
    </View>
  );
}
