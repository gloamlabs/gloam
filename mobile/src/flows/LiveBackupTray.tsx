import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { EndIcon, EndPage } from '@/components/EndPage';
import { Lead } from '@/components/Lead';
import { Pick, PickIcon, Picks } from '@/components/Picks';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { WorkPage } from '@/components/WorkPage';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { PASSKEY_HOME } from '@/data/platform';
import { useMoney } from '@/money/MoneyProvider';
import { PasskeyBackupError } from '@/money/passkey';

type Step = 'start' | 'choose' | 'signature' | 'working' | 'done';

/** What the tray says about a backup made with the Gloam wallet's signature (web: TURNKEY_CAN_OPEN_TEXT). */
const TURNKEY_CAN_OPEN = "Your sign-in service makes and keeps your wallet's signatures. It, and Gloam through it, could also open a backup made this way, with your accounts on other networks in it. Only you can open a passkey backup.";

/**
 * The private-balance backup for a real account that has none (money status
 * "nobackup"), as the web does it (lib/embeddedRecovery): a passkey first; the
 * wallet's signature only where this phone can't make a passkey backup, and
 * only after saying Turnkey could open it.
 *
 * `start`: someone new setting up. Nothing is made until they tap, and the tray
 * first points anyone who already used Gloam on the web to Add this phone, so a
 * returning user doesn't start an empty wallet by mistake.
 */
export function LiveBackupTray({ onClose, start = false, onAddPhone }: { onClose: () => void; start?: boolean; onAddPhone?: () => void }) {
  const money = useMoney();
  const [step, setStep] = useState<Step>(start && MONEY_SEND_LIVE ? 'start' : money.passkeyBackup ? 'choose' : 'signature');
  const [mode, setMode] = useState<'create' | 'use' | 'signature'>('create');
  const [error, setError] = useState<string | null>(null);

  const run = async (m: 'create' | 'use' | 'signature') => {
    const go = m === 'signature' ? money.backUpWithSignature : money.backUpWithPasskey;
    if (!go) return;
    setMode(m);
    setError(null);
    setStep('working');
    try {
      await (m === 'signature' ? money.backUpWithSignature!() : money.backUpWithPasskey!(m));
      setStep('done');
    } catch (e) {
      const kind = e instanceof PasskeyBackupError ? e.kind : 'failed';
      if (kind === 'cancelled') {
        setStep(start && (m === 'create' || !money.passkeyBackup) ? 'start' : m === 'signature' ? 'signature' : 'choose');
        return;
      }
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      setError(e instanceof Error ? e.message : "The backup didn't finish. Try again.");
      // This phone can't make a passkey backup after all: the wallet's signature is the other way.
      setStep(kind === 'unsupported' && m === 'create' ? 'signature' : start && m !== 'use' ? (m === 'signature' && !money.passkeyBackup ? 'start' : m === 'create' ? 'start' : 'signature') : m === 'signature' ? 'signature' : 'choose');
    }
  };

  if (step === 'working') {
    return (
      <WorkPage onClose={onClose} label={mode === 'use' ? 'Opening your backup' : 'Sealing your backup'} />
    );
  }

  if (step === 'done') {
    return (
      <EndPage
        landed
        front={<EndIcon name="key" />}
        title={mode === 'use' ? 'Your balance is back' : start ? 'Your private balance is ready' : "You're backed up"}
        sub={mode === 'signature' ? 'Signing in to Gloam brings it back' : 'Your passkey brings it back, here or on gloam.trade'}
        onClose={onClose}
      />
    );
  }

  if (!MONEY_SEND_LIVE && !money.passkeyBackup) {
    return (
      <Tray page title="Open your backup" stepKey="unavailable" onClose={onClose} footer={<Button label="Check wallet again" large onPress={() => { onClose(); money.refresh(); }} />}>
        <Lead title={'No backup\nmatched'} sub="This build can’t open a passkey backup." />
      </Tray>
    );
  }

  if (step === 'start') {
    return (
      <Tray
        page
        title="Start"
        stepKey="start"
        onClose={onClose}
        footer={
          <View style={{ gap: 10 }}>
            {error ? (
              <T size={14} tone="danger" announce>
                {error}
              </T>
            ) : null}
            {money.passkeyBackup ? (
              <>
                <Button label="Create a passkey" large onPress={() => run('create')} />
                <Button label="Use my wallet’s signature instead" kind="quiet" onPress={() => setStep('signature')} />
              </>
            ) : (
              <Button label="Set up with my wallet" large onPress={() => run('signature')} />
            )}
          </View>
        }>
        <Lead
          title={'Start your\nprivate balance'}
          sub={
            money.passkeyBackup
              ? 'A passkey seals your balance and history. It brings them back here or on gloam.trade.'
              : 'Your Gloam wallet signs a key that seals your balance and history. Signing in to Gloam brings them back.'
          }
        />
        {onAddPhone ? (
          <Picks>
            <Pick first picture={<PickIcon name="phone" />} title="Used Gloam on the web?" sub="Add this phone, so your balance comes too" spoken="Used Gloam on the web? Add this phone instead, so your balance comes with you." onPress={onAddPhone} />
          </Picks>
        ) : null}
        {money.passkeyBackup ? null : (
          <T size={13} tone="soft" style={{ marginTop: 16 }}>
            {TURNKEY_CAN_OPEN}
          </T>
        )}
      </Tray>
    );
  }

  if (step === 'signature') {
    return (
      <Tray
        page
        title={start ? 'Start' : 'Back up'}
        stepKey="signature"
        onClose={onClose}
        onBack={start ? () => setStep('start') : money.passkeyBackup ? () => setStep('choose') : undefined}
        footer={
          <View style={{ gap: 10 }}>
            {error ? (
              <T size={14} tone="danger" announce>
                {error}
              </T>
            ) : null}
            <Button label="Back up with my wallet" large onPress={() => run('signature')} />
          </View>
        }>
        <Lead
          title={'Back up with\nyour wallet'}
          sub={money.passkeyBackup ? 'Your Gloam wallet can sign a backup key instead of a passkey.' : "This phone can't make a passkey backup. Your Gloam wallet can sign a backup key instead."}
        />
        <T size={14} tone="soft">
          {TURNKEY_CAN_OPEN}
        </T>
        <T size={14} tone="soft" style={{ marginTop: 14 }}>
          Already have a passkey backup? Open it on gloam.trade instead. A new backup here won’t bring that money back.
        </T>
      </Tray>
    );
  }

  return (
    <Tray
      page
      title="Open your backup"
      stepKey="choose"
      onClose={onClose}
      footer={
        <View style={{ gap: 10 }}>
          {error ? (
            <T size={14} tone="danger" announce>
              {error}
            </T>
          ) : null}
          <Button label="Use my recovery passkey" large onPress={() => run('use')} />
          {MONEY_SEND_LIVE && <Button label="Create a new backup" kind="quiet" onPress={() => run('create')} />}
        </View>
      }>
      <Lead title={'Bring your\nbalance back'} sub={`Choose your Gloam recovery passkey in ${PASSKEY_HOME} to restore your balance and activity.`} />
    </Tray>
  );
}
