import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useState } from 'react';
import { Share, View } from 'react-native';

import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { QR } from '@/components/QR';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { networkNamed } from '@/data/networks';
import { CHAIN_NETWORK } from '@/money/chains/assets';
import type { ChainAccount } from '@/money/chains/ChainsProvider';
import { usePalette } from '@/theme';

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`;

// What paying this address does on each chain, as gloam.trade's Receive says it.
const NOTE: Record<ChainAccount['chain'], string> = {
  solana: 'People on Gloam pay you privately here. The amount stays hidden; the address shows on Solana.',
  starknet: 'People on Gloam pay you privately here. USDC sent from an exchange lands here too, and Home offers to add it privately.',
};

/**
 * Receive on a Solana or Starknet Home: that chain's private account, never the
 * EVM receive address. With more than one account on the chain, you pick which.
 */
export function ChainReceiveFlow({ accounts, onClose }: { accounts: ChainAccount[]; onClose: () => void }) {
  const p = usePalette();
  const [i, setI] = useState(0);
  const [picking, setPicking] = useState(false);
  const [copied, setCopied] = useState(false);
  const a = accounts[Math.min(i, accounts.length - 1)];
  const network = CHAIN_NETWORK[a.chain];
  const net = networkNamed(network);

  const copy = async () => {
    await Clipboard.setStringAsync(a.address);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  if (picking) {
    return (
      <Tray title="Which account" stepKey="pick" onClose={onClose} onBack={() => setPicking(false)}>
        <View style={{ paddingTop: 6 }}>
          {accounts.map((x, k) => (
            <Press
              key={x.id}
              haptic="select"
              onPress={() => {
                setI(k);
                setPicking(false);
              }}
              accessibilityState={{ selected: k === i }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 56, borderTopWidth: k ? 1 : 0, borderTopColor: p.line }}>
              <Image source={net.logo} style={{ width: 32, height: 32, borderRadius: 10 }} />
              <T size={16} style={{ flex: 1 }}>
                {short(x.address)}
              </T>
              {k === i ? <Icon name="check" size={18} color={p.seal} /> : null}
            </Press>
          ))}
        </View>
      </Tray>
    );
  }

  return (
    <Tray title="Receive" stepKey="show" onClose={onClose}>
      <View style={{ alignItems: 'center', paddingTop: 18 }}>
        <Press
          haptic="none"
          onLongPress={() => void copy()}
          accessibilityRole="image"
          accessibilityLabel={`Your private address on ${network} as a QR code`}
          accessibilityHint="Long press to copy the address"
          style={{ padding: 18, borderRadius: 28, backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: p.line }}>
          <QR value={a.address} size={208} ink="#0B0C0E" paper="#FFFFFF" />
        </Press>
        <Press haptic="none" onPress={() => void copy()} accessibilityLabel={copied ? 'Copied' : 'Copy your private address'} style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 16, padding: 4 }}>
          <T size={14} tone="soft">
            {copied ? 'Copied' : `${a.address.slice(0, 10)}…${a.address.slice(-6)}`}
          </T>
          <Icon name={copied ? 'check' : 'copy'} size={15} color={p.textSoft} />
        </Press>
        <Press
          haptic="select"
          disabled={accounts.length < 2}
          onPress={() => setPicking(true)}
          accessibilityLabel={accounts.length > 1 ? `${network} account ${short(a.address)}. Choose another` : `On ${network}`}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12, height: 36, paddingLeft: 6, paddingRight: 12, borderRadius: 18, backgroundColor: p.surface }}>
          <Image source={net.logo} style={{ width: 24, height: 24, borderRadius: 7 }} />
          <T size={14} weight="medium">
            {accounts.length > 1 ? `${short(a.address)} on ${network}` : `On ${network}`}
          </T>
          {accounts.length > 1 ? (
            <View style={{ transform: [{ rotate: '90deg' }] }}>
              <Icon name="chevron" size={14} color={p.textSoft} />
            </View>
          ) : null}
        </Press>
        <T size={14} tone="faint" style={{ textAlign: 'center', marginTop: 16, maxWidth: 300 }}>
          {NOTE[a.chain]}
        </T>
      </View>
      <View style={{ marginTop: 20 }}>
        <Button label="Share" icon="share" onPress={() => Share.share({ message: `Pay me privately on Gloam, on ${network}.\n${a.address}` }).catch(() => {})} />
      </View>
    </Tray>
  );
}
