import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Share, View } from 'react-native';

import { Button } from '@/components/Button';
import { EndIcon, EndPage } from '@/components/EndPage';

/** A proof made on this phone, ready to hand over: a gloam.trade/verify link, or its text when that is too long for one. */
export function ProofReady({ proof, onClose }: { proof: { text: string; url: string | null; verifier: string }; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const share = proof.url ?? proof.text;
  return (
    <EndPage
      stepKey="made"
      front={<EndIcon name="check" />}
      title="Proof ready"
      sub={`For ${proof.verifier}. Anyone with it can check it at gloam.trade/verify.${proof.url ? '' : ' It is too long for a link: copy it and paste it there.'}`}
      onClose={onClose}
      footer={
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button
              label={copied ? 'Copied' : 'Copy'}
              kind="secondary"
              large
              flex
              onPress={async () => {
                await Clipboard.setStringAsync(share);
                void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
                setCopied(true);
              }}
            />
            <Button label="Share" large flex onPress={() => Share.share({ message: share }).catch(() => {})} />
          </View>
          <Button label="Done" kind="quiet" onPress={onClose} />
        </View>
      }
    />
  );
}
