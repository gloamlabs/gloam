import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { Share, useWindowDimensions, View } from 'react-native';

import { Button } from '@/components/Button';
import { Fact } from '@/components/Facts';
import { Skeleton } from '@/components/Loaders';
import { Pick } from '@/components/Picks';
import { DenseQR } from '@/components/QR';
import { QRCard } from '@/components/QRCard';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { networkNamed } from '@/data/networks';
import { CHAIN_ASSETS, CHAIN_NETWORK } from '@/money/chains/assets';
import { chains as engine } from '@/money/chains';
import { useChains, type ChainAccount } from '@/money/chains/ChainsProvider';
import { shortAddress as short } from '@/money/chains/rules';
import type { StellarRequestLinks } from '@/money/chains/types';

// What paying this address does on each chain, as gloam.trade's Receive says it.
const NOTE: Record<ChainAccount['chain'], string> = {
  solana: 'People on Gloam pay you privately here. The amount stays hidden; the address shows on Solana.',
  starknet: 'People on Gloam pay you here, and nobody else sees who paid or how much.',
  stellar: 'People on Gloam pay you privately here. A payment is yours once you accept it.',
};

/**
 * Receive on a chain with accounts of its own (ReceiveFlow, once that network is picked): that
 * chain's private account, never the EVM receive address. With more than one there, you pick which.
 * A private address on Stellar is too long for a QR code, so its code is a link that
 * opens Pay with the address filled in, as on gloam.trade.
 */
export function ChainReceiveFlow({ accounts, onNetwork, onRequest, onAdd, onClaim, onClose }: { accounts: ChainAccount[]; /** To another network. */ onNetwork?: () => void; /** To a request for an amount, paid into this account. */ onRequest?: (address: string) => void; /** To adding your own money. */ onAdd?: () => void; onClaim?: () => void; onClose: () => void }) {
  const [i, setI] = useState(0);
  const [picking, setPicking] = useState(false);
  const [copied, setCopied] = useState(false);
  const a = accounts[Math.min(i, accounts.length - 1)];
  const network = CHAIN_NETWORK[a.chain];
  const net = networkNamed(network);
  const [asset, ...others] = CHAIN_ASSETS[a.chain];
  const { act } = useChains();
  const wide = Math.min(useWindowDimensions().width - 88, 320);
  // Stellar: the link for the code. Null: it couldn't be made, and the address can still be copied.
  const [made, setMade] = useState<{ id: string; links: StellarRequestLinks | null } | null>(null);
  const stellar = a.chain === 'stellar';
  useEffect(() => {
    if (!stellar) return;
    let live = true;
    act(a.id, () => engine.stellar.request(a.id), false).then(
      (links) => live && setMade({ id: a.id, links }),
      () => live && setMade({ id: a.id, links: null }),
    );
    return () => {
      live = false;
    };
  }, [a.id, stellar, act]);
  const links = made?.id === a.id ? made.links : undefined;

  const copy = async () => {
    await Clipboard.setStringAsync(a.address);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  if (picking) {
    return (
      <Tray page title="Which account" stepKey="pick" onClose={onClose} onBack={() => setPicking(false)}>
        <View style={{ paddingTop: 12 }}>
          {accounts.map((x, k) => (
            <Pick
              key={x.id}
              first={k === 0}
              picture={<Image source={net.logo} style={{ width: 40, height: 40, borderRadius: 12 }} />}
              title={short(x.address)}
              sub={`On ${network}`}
              spoken={short(x.address)}
              chosen={k === i}
              onPress={() => {
                setI(k);
                setPicking(false);
              }}
            />
          ))}
        </View>
      </Tray>
    );
  }

  return (
    <Tray
      page
      title="Receive"
      stepKey="show"
      onClose={onClose}
      footer={
        <View style={{ flexDirection: 'row', gap: 10 }}>
          <Button label={copied ? 'Copied' : 'Copy'} kind="secondary" large flex onPress={() => void copy()} />
          <Button label="Share" large flex onPress={() => Share.share({ message: `Pay me privately on Gloam, on ${network}.\n${links ? links.url : a.address}` }).catch(() => {})} />
        </View>
      }>
      <QRCard value={stellar ? undefined : a.address} share={0.34} label={`Your private address on ${network} as a QR code`} hint="Long press to copy the address" onLongPress={() => void copy()}>
        {!stellar ? undefined : links ? (
          <DenseQR value={links.qr} size={wide} ink="#0B0C0E" />
        ) : links === null ? (
          <View style={{ width: wide, height: 120, alignItems: 'center', justifyContent: 'center' }}>
            <T size={14} style={{ color: '#0B0C0E', textAlign: 'center' }}>
              No code right now. Copy the address instead.
            </T>
          </View>
        ) : (
          <Skeleton width={wide} height={wide} radius={12} />
        )}
      </QRCard>
      <T size={28} weight="medium" tight tnum={false} style={{ marginTop: 22 }}>
        {stellar ? short(a.address) : `${a.address.slice(0, 8)}…${a.address.slice(-6)}`}
      </T>
      <T size={14} tone="soft" style={{ marginTop: 6 }}>
        {NOTE[a.chain]}
      </T>
      <View style={{ marginTop: 14 }}>
        <Fact
          first
          label="They pay you"
          value={
            <>
              <Image source={net.logo} style={{ width: 20, height: 20, borderRadius: 6 }} />
              <T size={14} weight="medium">
                {others.length ? `On ${network}` : `${asset.symbol} on ${network}`}
              </T>
            </>
          }
          onPress={onNetwork}
        />
        {accounts.length > 1 ? <Fact label="Account" value={short(a.address)} onPress={() => setPicking(true)} /> : null}
        {onRequest && !stellar ? <Fact label="Ask for an amount" value="Request" onPress={() => onRequest(a.address)} /> : null}
        {onAdd ? <Fact label="Your own money" value="From a wallet or exchange" onPress={onAdd} /> : null}
        {onClaim ? <Fact label="Someone sent a link" value="Claim it" onPress={onClaim} /> : null}
      </View>
    </Tray>
  );
}
