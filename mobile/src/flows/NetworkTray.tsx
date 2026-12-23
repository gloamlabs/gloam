import { Image } from 'expo-image';
import { router } from 'expo-router';
import { View } from 'react-native';

import { SmallAmount, spokenAmount } from '@/components/Amount';
import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { ALL, useActivity } from '@/activity';
import { ACCOUNT_NETWORKS, PRIVATE_NETWORKS } from '@/data/networks';
import { CHAIN_NETWORK } from '@/money/chains/assets';
import { useChains } from '@/money/chains/ChainsProvider';
import { usePalette } from '@/theme';

export { ALL };

/** Three logos overlapping: "every network". */
export function NetworkStack({ size = 20 }: { size?: number }) {
  const p = usePalette();
  return (
    <View style={{ flexDirection: 'row' }}>
      {PRIVATE_NETWORKS.slice(0, 3).map((n, i) => (
        <Image key={n.name} source={n.logo} style={{ width: size, height: size, borderRadius: size * 0.3, marginLeft: i === 0 ? 0 : -size * 0.35, borderWidth: 1.5, borderColor: p.bg }} />
      ))}
    </View>
  );
}

/** Every network with its logo, the chosen one checked. */
export function NetworkList({ value, onPick }: { value: string; onPick: (n: string) => void }) {
  const p = usePalette();
  return (
    <View style={{ marginTop: 8 }}>
      {PRIVATE_NETWORKS.map((n, i) => (
        <Press
          key={n.name}
          haptic="select"
          onPress={() => onPick(n.name)}
          accessibilityLabel={n.name}
          accessibilityState={{ selected: n.name === value }}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 11, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: p.line }}>
          <Image source={n.logo} style={{ width: 32, height: 32, borderRadius: 10 }} />
          <T size={16} weight={n.name === value ? 'medium' : 'regular'} style={{ flex: 1 }}>
            {n.name}
          </T>
          <View style={{ width: 22, alignItems: 'flex-end' }}>{n.name === value ? <Icon name="check" size={18} color={p.text} /> : null}</View>
        </Press>
      ))}
    </View>
  );
}

/** Pick a network to look at, or all of them. Private balances on each, no public switch. */
export function NetworkTray({ value, sealed, onPick, onClose, balances }: { balances?: Partial<Record<string, number>>; value: string; sealed: boolean; onPick: (n: string) => void; onClose: () => void }) {
  const p = usePalette();
  const { balanceOn } = useActivity();
  const chains = useChains();
  const open = new Set<string>(chains.accounts.map((a) => CHAIN_NETWORK[a.chain]));
  const nets = [...PRIVATE_NETWORKS, ...ACCOUNT_NETWORKS.filter((n) => open.has(n.name) && !PRIVATE_NETWORKS.some((x) => x.name === n.name))];
  const rows = [{ name: ALL, logo: null as number | null }, ...nets.map((n) => ({ name: n.name, logo: n.logo as number | null }))];
  return (
    <Tray title="Network" stepKey="network" onClose={onClose}>
      <View style={{ marginTop: 8 }}>
        {rows.map((r, i) => {
          const amount = balances ? balances[r.name] : balanceOn(r.name);
          const on = r.name === value;
          return (
            <Press
              key={r.name}
              haptic="select"
              onPress={() => onPick(r.name)}
              accessibilityLabel={amount == null ? r.name : `${r.name}, ${spokenAmount(amount, sealed)}`}
              accessibilityState={{ selected: on }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 11, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: p.line }}>
              <View style={{ width: 34, alignItems: 'center' }}>
                {r.logo ? <Image source={r.logo} style={{ width: 32, height: 32, borderRadius: 10 }} /> : <NetworkStack size={22} />}
              </View>
              <T size={16} weight={on ? 'medium' : 'regular'} style={{ flex: 1 }}>
                {r.name}
              </T>
              {amount != null ? <SmallAmount value={amount} sealed={sealed} /> : null}
              <View style={{ width: 22, alignItems: 'flex-end' }}>{on ? <Icon name="check" size={18} color={p.text} /> : null}</View>
            </Press>
          );
        })}
        {process.env.EXPO_PUBLIC_STELLAR_TESTNET === '1' && (
          <Press onPress={() => { onClose(); router.push('/stellar'); }} accessibilityLabel="Stellar testnet wallet"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 16, borderTopWidth: 1, borderTopColor: p.line }}>
            <View style={{ width: 34, alignItems: 'center' }}><Icon name="globe" color={p.text} /></View>
            <T size={16} style={{ flex: 1 }}>Stellar</T>
            <T size={14} tone="soft">Testnet</T>
            <Icon name="chevron" size={16} color={p.textSoft} />
          </Press>
        )}
      </View>
    </Tray>
  );
}
