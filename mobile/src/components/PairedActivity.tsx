import { Image } from 'expo-image';
import { View, useWindowDimensions } from 'react-native';
import { NETWORKS } from '@/data/networks';
import { linkStatus, clockText, dayText, quantityText } from '@/lib/pairedDisplay';
import type { Entry, Line } from '@/lib/phoneProtocol';
import { tokenLogo } from '@/money/tokenLogo';
import { usePalette } from '@/theme';
import { SmallAmount } from './Amount';
import { Press } from './Press';
import { T } from './T';

function AssetMark({ symbol, network }: Pick<Line, 'symbol' | 'network'>) {
  const p = usePalette();
  const chain = NETWORKS.find((n) => n.name === network)?.logo;
  const token = tokenLogo(symbol);
  const native = symbol === 'ETH' ? 'Ethereum' : symbol === 'BNB' ? 'BNB Chain' : '';
  const logo = typeof token === 'number' ? token : NETWORKS.find((n) => n.name === native)?.logo;
  return (
    <View accessible={false} style={{ width: 42, height: 42, justifyContent: 'center' }}>
      {logo ? (
        <Image source={logo} style={{ width: 38, height: 38, borderRadius: 19 }} />
      ) : (
        <View
          style={{
            width: 38,
            height: 38,
            borderRadius: 19,
            backgroundColor: p.surface,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <T weight="medium" size={14}>
            {symbol.slice(0, 2)}
          </T>
        </View>
      )}
      {!!chain && (
        <View
          style={{ position: 'absolute', bottom: 0, right: 0, backgroundColor: p.bg, padding: 2, borderRadius: 8 }}
        >
          <Image source={chain} style={{ width: 15, height: 15, borderRadius: 5 }} />
        </View>
      )}
    </View>
  );
}

export function PairedRow({
  item,
  hidden,
  onPress,
  recent = false,
  today,
}: {
  item: Entry | Line;
  hidden: boolean;
  onPress: () => void;
  recent?: boolean;
  today: Date;
}) {
  const { width, fontScale } = useWindowDimensions();
  const activity = 'kind' in item;
  const status = activity ? linkStatus(item.kind) : null;
  const label = activity ? (status ? 'Link · ' + status : item.kind) : item.symbol;
  const when = activity && item.at ? (recent ? dayText(item.at, today) : clockText(item.at)) : '';
  const detail = [item.network, when].filter(Boolean).join(' · ');
  const quantity = hidden ? '••••' : quantityText(item.quantity);
  const stacked = width / fontScale < 260;
  return (
    <Press
      onPress={onPress}
      accessibilityHint="Show details"
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 14 }}
    >
      <AssetMark symbol={item.symbol} network={item.network} />
      <View
        style={{
          flex: 1,
          flexDirection: stacked ? 'column' : 'row',
          alignItems: stacked ? 'flex-start' : 'center',
          gap: stacked ? 4 : 10,
        }}
      >
        <View style={{ flexShrink: 1, flexGrow: 1, gap: 3 }}>
          <T weight="medium" size={16}>
            {label}
          </T>
          <T size={13} tone="soft">
            {detail}
          </T>
        </View>
        <View
          style={{ maxWidth: stacked ? '100%' : '46%', alignItems: stacked ? 'flex-start' : 'flex-end', gap: 3 }}
        >
          <T size={16} weight="medium" numberOfLines={1} ellipsizeMode="tail">
            {quantity}
          </T>
          {activity ? (
            <T size={13} tone="soft">
              {item.symbol}
            </T>
          ) : item.usd !== null && !hidden ? (
            <SmallAmount value={item.usd} />
          ) : null}
        </View>
      </View>
    </Press>
  );
}
