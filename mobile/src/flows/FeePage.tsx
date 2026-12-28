/**
 * The wallet can't pay a network's own fee: said in red, with the one thing that fixes it.
 * It shows where to send the coin, about how much, and looks for it every few seconds, so
 * the add carries on by itself the moment it lands.
 */
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { formatUnits } from 'viem';

import { CopyLine } from '@/components/CopyLine';
import { Fact } from '@/components/Facts';
import { Icon } from '@/components/Icon';
import { WavePill } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { QRCard } from '@/components/QRCard';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { ownFee, units, type FeeCheck } from '@/money/deposit';
import { useMoney } from '@/money/MoneyProvider';
import { usdPrices } from '@/money/prices';
import { tokenLogo } from '@/money/tokenLogo';
import { useWalletFunds } from '@/money/walletFunds';
import { usePalette } from '@/theme';

/** The red line on any page the fee holds up; a tap opens the page that fixes it. */
export function FeeMissing({ fee, onPress }: { fee: FeeCheck; onPress: () => void }) {
  const p = usePalette();
  const says = fee.have > 0n ? `Not enough ${fee.coin} for the network fee` : `No ${fee.coin} for the network fee`;
  return (
    <Press
      haptic="select"
      scaleTo={0.985}
      onPress={onPress}
      accessibilityLabel={`${says}. Add some`}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 56, borderRadius: 20, paddingHorizontal: 16, paddingVertical: 12, backgroundColor: p.surface }}>
      <T size={14} weight="medium" tone="danger" announce style={{ flex: 1 }}>
        {says}
      </T>
      <T size={14} weight="medium">
        Add some
      </T>
      <Icon name="chevron" size={15} color={p.textSoft} />
    </Press>
  );
}

export function FeePage({ fee: first, onReady, onClose, onBack }: { fee: FeeCheck; /** The coin landed: the fee can be paid now. */ onReady: () => void; onClose: () => void; onBack: () => void }) {
  const wallet = useMoney().depositAddress;
  const read = useWalletFunds(first.net)?.fee ?? null;
  // What Gloam would cover for a deposit doesn't count where the wallet pays for itself.
  const fee = read && first.own ? ownFee(first.net, read.have, first.cost) : (read ?? first);
  const [price, setPrice] = useState<number | null>(null);
  const { net, coin } = first;

  const id = net.priced.find((t) => t.symbol === coin)?.coingecko;
  useEffect(() => {
    if (!id) return;
    let live = true;
    usdPrices([id]).then(
      (got) => live && setPrice(got[id] ?? null),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [id]);

  const ready = useRef(onReady);
  useEffect(() => {
    ready.current = onReady;
  });
  // The add that sent you here may cost more than the first look said: its own figure counts.
  const enough = !fee.missing && fee.have >= first.cost;
  useEffect(() => {
    if (!enough) return;
    void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    ready.current();
  }, [enough]);

  const usd = price === null ? null : Number(formatUnits(fee.ask, 18)) * price;
  const about = `${units(fee.ask, 18)} ${coin}${usd !== null && usd >= 0.01 ? ` ($${usd.toFixed(2)})` : ''}`;
  return (
    <Tray page title="Network fee" stepKey="fee" onClose={onClose} onBack={onBack} footer={<WavePill label={`Looking for your ${coin}`} />}>
      <View style={{ paddingTop: 18 }}>
        <Image source={tokenLogo(coin)} style={{ width: 52, height: 52, borderRadius: 26 }} />
        <T size={28} weight="medium" tight tone="danger" style={{ marginTop: 16 }}>
          {fee.have > 0n ? `Not enough ${coin}\nfor the fee` : `No ${coin}\nfor the fee`}
        </T>
        <T size={14} tone="soft" style={{ marginTop: 6, marginBottom: 8 }}>
          {`${net.name} takes its own fee, in ${coin}. Send some here, on ${net.name} only, and this carries on by itself.`}
        </T>
        <View style={{ marginBottom: 14 }}>
          <Fact first label="Send about" value={about} />
          <Fact label="You have" tone="danger" value={`${units(fee.have, 18)} ${coin}`} />
        </View>
        {wallet ? (
          <>
            <QRCard value={wallet} share={0.2} label={`Your address on ${net.name} as a QR code`} />
            <View style={{ marginTop: 14 }}>
              <CopyLine text={wallet} spoken={`Copy your address on ${net.name}`} />
            </View>
          </>
        ) : null}
      </View>
    </Tray>
  );
}
