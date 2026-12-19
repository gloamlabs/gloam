import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { DotMatrix } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { SuccessMark } from '@/components/Sealing';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { PASSKEY_HOME } from '@/data/platform';
import { useMoney } from '@/money/MoneyProvider';
import { usePalette } from '@/theme';
import { PasskeyBackupError } from '@/money/passkey';

type Step = 'start' | 'choose' | 'signature' | 'working' | 'done';

/** What the tray says about a backup made with the Gloam wallet's signature (web: TURNKEY_CAN_OPEN_TEXT). */
const TURNKEY_CAN_OPEN = "Turnkey makes your wallet's signatures and keeps a record of them, so Turnkey could also open a backup made this way. Only you can open a passkey backup.";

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
  const p = usePalette();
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
      <Tray title="" stepKey="working" onClose={onClose} locked>
        <View style={{ alignItems: 'center', paddingVertical: 26, gap: 18 }}>
          <DotMatrix size={84} />
          <T size={20} weight="bold">
            {mode === 'use' ? 'Opening your backup' : 'Sealing your backup'}
          </T>
        </View>
      </Tray>
    );
  }

  if (step === 'done') {
    return (
      <Tray bare stepKey="done" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingVertical: 22, gap: 16 }}>
          <SuccessMark haptic />
          <View style={{ alignItems: 'center', gap: 4 }}>
            <T size={20} weight="bold">
              {mode === 'use' ? 'Your balance is back' : start ? 'Your private balance is ready' : "You're backed up"}
            </T>
            <T size={14} tone="soft" style={{ textAlign: 'center' }}>
              {mode === 'signature' ? 'Signing in to Gloam brings it back' : 'Your passkey brings it back, here or on gloam.trade'}
            </T>
          </View>
        </View>
        <Button label="Done" onPress={onClose} />
      </Tray>
    );
  }

  if (!MONEY_SEND_LIVE && !money.passkeyBackup) {
    return (
      <Tray title="Open your backup" stepKey="unavailable" onClose={onClose}>
        <View style={{ paddingTop: 10, gap: 14 }}>
          <T size={15} tone="soft">No backup matched this wallet signature. This build can’t open a Gloam recovery passkey. A read-only snapshot can show amounts without unlocking the wallet.</T>
          <Button label="Check wallet again" onPress={() => { onClose(); money.refresh(); }} />
        </View>
      </Tray>
    );
  }

  if (step === 'start') {
    return (
      <Tray title="Start your private balance" stepKey="start" onClose={onClose}>
        <View style={{ paddingTop: 10, gap: 14 }}>
          <T size={15} tone="soft">
            {money.passkeyBackup
              ? 'A passkey seals your balance and history. It brings them back here or on gloam.trade.'
              : 'Your Gloam wallet signs a key that seals your balance and history. Signing in to Gloam brings them back.'}
          </T>
          {onAddPhone ? (
            <Press haptic="select" onPress={onAddPhone} accessibilityRole="button" style={{ paddingVertical: 12, paddingHorizontal: 14, borderRadius: 14, borderWidth: 1, borderColor: p.line }}>
              <T size={14} weight="medium">Used Gloam on the web?</T>
              <T size={14} tone="soft">Add this phone instead, so your balance comes with you.</T>
            </Press>
          ) : null}
          {money.passkeyBackup ? (
            <>
              <Button label="Create a passkey" onPress={() => run('create')} />
              <Press haptic="select" onPress={() => setStep('signature')} style={{ alignSelf: 'center', paddingVertical: 12 }}>
                <T size={14} tone="soft">Use my wallet’s signature instead</T>
              </Press>
            </>
          ) : (
            <>
              <T size={13} tone="faint">{TURNKEY_CAN_OPEN}</T>
              {error ? (
                <T size={14} accessibilityRole="alert">
                  {error}
                </T>
              ) : null}
              <Button label="Set up with my wallet" onPress={() => run('signature')} />
            </>
          )}
        </View>
      </Tray>
    );
  }

  if (step === 'signature') {
    return (
      <Tray title={start ? 'Start your private balance' : 'Back up your balance'} stepKey="signature" onClose={onClose} onBack={start ? () => setStep('start') : money.passkeyBackup ? () => setStep('choose') : undefined}>
        <View style={{ paddingTop: 10, gap: 14 }}>
          <T size={15} tone="soft">
            {money.passkeyBackup ? 'Your Gloam wallet can sign a backup key instead of a passkey.' : "This phone can't make a passkey backup. Your Gloam wallet can sign a backup key instead."}
          </T>
          <T size={14} tone="soft">
            {TURNKEY_CAN_OPEN}
          </T>
          {error ? (
            <T size={14} accessibilityRole="alert">
              {error}
            </T>
          ) : null}
          <T size={14} tone="soft">If you already have a passkey backup, use it on a supported device. A new backup won’t restore those funds.</T>
          <Button label="Back up with my wallet" onPress={() => run('signature')} />
        </View>
      </Tray>
    );
  }

  return (
    <Tray title="Open your backup" stepKey="choose" onClose={onClose}>
      <View style={{ paddingTop: 10, gap: 14 }}>
        <T size={15} tone="soft">
          {`Choose your Gloam recovery passkey in ${PASSKEY_HOME} to restore your balance and activity.`}
        </T>
        {error ? (
          <T size={14} accessibilityRole="alert">
            {error}
          </T>
        ) : null}
        <Button label="Use my recovery passkey" onPress={() => run('use')} />
        {MONEY_SEND_LIVE && <Press haptic="select" onPress={() => run('create')} style={{ alignSelf: 'center', paddingVertical: 12 }}>
          <T size={14} tone="soft">Create a new backup</T>
        </Press>}
      </View>
    </Tray>
  );
}
