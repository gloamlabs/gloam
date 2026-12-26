import { Image } from 'expo-image';
import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { ALL, useActivity } from '@/activity';
import { SmallAmount, spokenAmount } from '@/components/Amount';
import { BalanceHero } from '@/components/BalanceHero';
import { HERO_H } from '@/components/BalanceLines';
import { HoldingRow } from '@/components/HoldingRow';
import { Icon } from '@/components/Icon';
import { Pick } from '@/components/Picks';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { LINES } from '@/data/balanceLine';
import { ACCOUNT_NETWORKS, networkNamed, PRIVATE_NETWORKS } from '@/data/networks';
import { split } from '@/data/split';
import { CHAIN_NETWORK } from '@/money/chains/assets';
import { useChains } from '@/money/chains/ChainsProvider';
import { useRows } from '@/money/rows';
import { useSession } from '@/session';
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
  return (
    <View>
      {PRIVATE_NETWORKS.map((n, i) => (
        <Pick key={n.name} first={i === 0} picture={<Image source={n.logo} style={{ width: 36, height: 36, borderRadius: 11 }} />} title={n.name} spoken={n.name} chosen={n.name === value} onPress={() => onPick(n.name)} />
      ))}
    </View>
  );
}

/** A network's logo as a tile. Base's is a small square in an empty picture, so it is drawn larger to fill its own. */
function Logo({ name, logo, size, radius }: { name: string; logo: number; size: number; radius: number }) {
  const drawn = name === 'Base' ? size * 1.56 : size;
  return (
    <View style={{ width: size, height: size, borderRadius: radius, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
      <Image source={logo} style={{ width: drawn, height: drawn }} />
    </View>
  );
}
const square = (n: { name: string; logo: number }) => <Logo name={n.name} logo={n.logo} size={40} radius={12} />;

/** The four networks people know best, as one picture the size of a logo. */
function Every() {
  return (
    <View style={{ width: 40, height: 40, flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
      {PRIVATE_NETWORKS.slice(0, 4).map((n) => (
        <Logo key={n.name} name={n.name} logo={n.logo} size={18} radius={5.5} />
      ))}
    </View>
  );
}

const both = (list: string[]) => (list.length < 3 ? list.join(' and ') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

/**
 * Which network to look at, or all of them. The lines are the split: each network has its
 * share of the 36, and the one being looked at is in ink. Private balances only.
 */
export function NetworkTray({ value, sealed, onPick, onClose, balances }: { /** Amounts read some other way (a saved snapshot); empty when none can be read. */ balances?: Partial<Record<string, number>>; value: string; sealed: boolean; onPick: (n: string) => void; onClose: () => void }) {
  const p = usePalette();
  const { height: screen } = useWindowDimensions();
  const hero = Math.round(Math.min(216, Math.max(HERO_H, screen * 0.23)));
  const { setHidden } = useSession();
  const { balanceOn } = useActivity();
  const chains = useChains();
  const coins = useRows();
  const open = new Set<string>(chains.accounts.map((a) => CHAIN_NETWORK[a.chain]));
  const amount = (name: string) => (balances ? balances[name] : balanceOn(name));
  const nets = [...PRIVATE_NETWORKS, ...ACCOUNT_NETWORKS.filter((n) => open.has(n.name) && !PRIVATE_NETWORKS.some((x) => x.name === n.name))].map((n) => ({ ...n, usd: amount(n.name) }));
  const known = !balances || nets.some((n) => n.usd != null);
  const held = nets.filter((n) => (n.usd ?? 0) >= 0.005).sort((a, b) => b.usd! - a.usd!);
  const empty = nets.filter((n) => !held.includes(n));

  const lines = split(held.map((n) => n.usd!), LINES, hero - 100);
  const at = held.findIndex((n) => n.name === value);
  const lit = value === ALL ? ([0, LINES - 1] as const) : at < 0 ? ([-2, -2] as const) : ([lines.parts[at]!.from, lines.parts[at]!.to] as const);

  const row = (name: string, picture: ReactNode, usd: number | undefined, sub?: string) => (
    <HoldingRow
      key={name}
      picture={picture}
      name={name}
      sub={sub}
      spoken={usd == null ? name : spokenAmount(usd, sealed)}
      right={
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          {usd != null ? <SmallAmount value={usd} sealed={sealed} strong /> : null}
          {name === value ? <Icon name="check" size={18} color={p.text} /> : null}
        </View>
      }
      on={name === value}
      onPress={() => onPick(name)}
    />
  );
  return (
    <Tray page title="Network" stepKey="network" onClose={onClose}>
      <View style={{ paddingTop: 18 }}>
        {known ? <BalanceHero title={value === ALL ? 'Private balance' : `Private balance on ${value}`} value={amount(value) ?? 0} sealed={sealed} height={hero} heights={lines.heights} lit={lit} onSeal={setHidden} /> : null}
        <View style={{ marginTop: known ? 14 : 0 }}>
          {row(ALL, <Every />, known ? amount(ALL) : undefined, `${nets.length} networks`)}
          {held.map((n) => row(n.name, square(n), n.usd, balances ? undefined : both([...new Set(coins.filter((r) => r.network === n.name).map((r) => r.symbol))])))}
        </View>
        {empty.length ? (
          <View style={{ marginTop: 14 }}>
            {known ? (
              <T size={13} weight="medium" tone="soft" style={{ marginBottom: 2 }}>
                Nothing here yet
              </T>
            ) : null}
            {empty.map((n) => row(n.name, square(n), undefined))}
          </View>
        ) : null}
        {process.env.EXPO_PUBLIC_STELLAR_TESTNET === '1' ? (
          <View style={{ marginTop: 14 }}>
            <T size={13} weight="medium" tone="soft" style={{ marginBottom: 2 }}>
              To try, with test money
            </T>
            <HoldingRow
              picture={square(networkNamed('Stellar'))}
              name="Stellar testnet"
              spoken="opens its own wallet"
              right={<Icon name="chevron" size={16} color={p.textSoft} />}
              onPress={() => {
                onClose();
                router.push('/stellar');
              }}
            />
          </View>
        ) : null}
      </View>
    </Tray>
  );
}
