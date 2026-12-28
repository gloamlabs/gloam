import { useState } from 'react';
import { View } from 'react-native';

import { useAuth } from '@/auth/Auth';
import { Button } from '@/components/Button';
import { FreeInput } from '@/components/FreeInput';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { useSession, WALLET_NAME } from '@/session';
import { font, usePalette } from '@/theme';

/** What this wallet is called at the top of Home. Kept for the account, on its other phones too; nobody you pay sees it. */
export function WalletNameTray({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const { prefs, nameWallet } = useSession();
  const { address } = useAuth();
  const [name, setName] = useState(prefs.walletName);
  const save = () => {
    nameWallet(name.replace(/\s+/g, ' ').trim() || WALLET_NAME, address);
    onClose();
  };
  return (
    <Tray title="Name this wallet" stepKey="walletname" onClose={onClose}>
      <View style={{ paddingTop: 14, gap: 14 }}>
        <View style={{ minHeight: 56, borderRadius: 18, backgroundColor: p.surface, paddingHorizontal: 18, justifyContent: 'center' }}>
          <FreeInput
            text={prefs.walletName === WALLET_NAME ? '' : prefs.walletName}
            autoFocus
            selectTextOnFocus
            maxLength={24}
            onChangeText={setName}
            onSubmitEditing={save}
            returnKeyType="done"
            submitBehavior="submit"
            placeholder={WALLET_NAME}
            placeholderTextColor={p.textFaint}
            autoCapitalize="words"
            autoCorrect={false}
            autoComplete="off"
            importantForAutofill="no"
            accessibilityLabel="Wallet name"
            style={{ fontFamily: font.medium, fontSize: 16, color: p.text }}
          />
        </View>
        <T size={13} tone="soft">
          Only you see this name.
        </T>
        <Button label="Save" large onPress={save} />
      </View>
    </Tray>
  );
}
