import * as Clipboard from 'expo-clipboard';
import { useState } from 'react';
import { Linking, View } from 'react-native';

import { Button } from '@/components/Button';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { shortTag } from '@/money/addresses';
import { useMoney } from '@/money/MoneyProvider';
import { PasskeyBackupError } from '@/money/passkey';
import { WEB_APP_URL } from '@/money/pq';

/** Never create a new backup or send a pasted address to a server. */
export function WebBackupTray({ onClose, onSnapshot, onRestored, onAddPhone }: { onClose: () => void; onSnapshot?: () => void; onRestored?: () => void; onAddPhone?: () => void }) {
  const money = useMoney();
  const [expected, setExpected] = useState('');
  const [error, report] = useState('');
  const [busy, wait] = useState(false);

  async function paste() {
    report('');
    setExpected('');
    try {
      const text = (await Clipboard.getStringAsync()).trim();
      if (!/^gloamr(?:1\.[\w-]{122}|2\.[\w-]{1666}|3\.[\w-]{28})$/.test(text)) {
        report('Copy the full Gloam address from Receive on the web.');
        return;
      }
      setExpected(text);
    } catch { report('Couldn’t paste the public address.'); }
  }

  async function restore() {
    if (busy || !expected || !money.backUpWithPasskey) return;
    wait(true);
    report('');
    try {
      await money.backUpWithPasskey('use', expected);
      if (onRestored) onRestored();
      else onClose();
    } catch (e) {
      report(e instanceof PasskeyBackupError ? e.message : 'Couldn’t open this passkey backup. Please try again.');
    } finally { wait(false); }
  }

  return (
    <Tray title="Passkey backup" stepKey="web-backup" onClose={busy ? () => {} : onClose}>
      <View style={{ paddingTop: 12, gap: 14 }}>
        <T size={15} tone="soft">Use the passkey for your existing wallet. The same email can open different private balances.</T>
        {money.passkeyBackup ? <>
          <T size={15}>Copy your public Gloam address from Receive on the web. We’ll check it against your passkey before switching backups on this phone. The backups stay separate.</T>
          {expected && <T size={15} weight="medium">{shortTag(expected)}</T>}
          {!busy && <Button kind="secondary" label="Paste web Gloam address" onPress={paste} />}
          {!!expected && <Button label="Switch to passkey backup" busy={busy} onPress={restore} />}
        </> : onAddPhone ? <>
          <T size={15}>Bring that wallet here with a code from gloam.trade. This phone then has the same balance, address and history.</T>
          <Button label="Add this phone" onPress={onAddPhone} />
          {onSnapshot && <Button kind="secondary" label="View a read-only snapshot" onPress={onSnapshot} />}
        </> : <>
          <T size={15}>This build can’t unlock your web passkey. Open Gloam in your browser for the full balance, history and payments.</T>
          <Button label="Open gloam.trade" onPress={() => void Linking.openURL(WEB_APP_URL).catch(() => report('Couldn’t open the browser.'))} />
          {onSnapshot && <Button kind="secondary" label="View a read-only snapshot" onPress={onSnapshot} />}
        </>}
        {!!error && <T size={14} accessibilityRole="alert">{error}</T>}
      </View>
    </Tray>
  );
}
