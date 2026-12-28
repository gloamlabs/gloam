import { View } from 'react-native';

import { HoldingRow } from '@/components/HoldingRow';
import { Icon } from '@/components/Icon';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { asCash, ofCoin } from '@/data/amounts';
import { networkNamed } from '@/data/networks';
import { CHAIN_NETWORK } from '@/money/chains/assets';
import type { ChainAccount } from '@/money/chains/ChainsProvider';
import { shortAddress, unitsText } from '@/money/chains/rules';
import type { MoneyNetwork } from '@/money/config';
import { chainPotKey, placeOf, potKey, type ChainPot } from '@/money/sources';
import type { Pot } from '@/money/spend';
import { tokenLogo } from '@/money/tokenLogo';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

/** A vault's network as people read it: "Base", or "Base, old vault" for money from before the post-quantum move. */
export const where = (net: MoneyNetwork) => (net.vault === 'old' ? `${net.name}, old vault` : net.name);

export type AccountPot = ChainPot<ChainAccount>;

/** Which money a send or cash out comes from: every coin in every vault and private account, on one list, fullest first. */
export function FromPage({ title, vaults, accounts, chosen, onVault, onAccount, onClose, onBack }: {
  title: string;
  vaults: readonly Pot[];
  accounts: readonly AccountPot[];
  /** The key of the one picked now (money/sources potKey or chainPotKey). */
  chosen: string;
  onVault: (pot: Pot) => void;
  onAccount: (pot: AccountPot) => void;
  onClose: () => void;
  onBack: () => void;
}) {
  const p = usePalette();
  const { hidden } = useSession();
  const rows = [
    ...vaults.map((x) => ({
      key: potKey(x),
      symbol: x.token.symbol,
      place: where(x.net),
      badge: networkNamed(x.net.name).logo,
      stable: x.stable,
      whole: Number(x.totalWei) / 10 ** x.token.decimals,
      held: x.stable ? asCash(x.totalWei, x.token.decimals) : ofCoin(x.totalWei, x.token.decimals, x.token.symbol),
      spoken: ofCoin(x.totalWei, x.token.decimals, x.token.symbol),
      pick: () => onVault(x),
    })),
    ...accounts.map((x) => ({
      key: chainPotKey(x),
      symbol: x.asset.symbol,
      place: placeOf(x, accounts, shortAddress),
      badge: networkNamed(CHAIN_NETWORK[x.account.chain]).logo,
      stable: x.asset.stable,
      whole: Number(x.units) / 10 ** x.asset.decimals,
      held: `${x.asset.stable ? '$' : ''}${unitsText(x.units, x.asset.decimals, x.asset.stable)}`,
      spoken: unitsText(x.units, x.asset.decimals, x.asset.stable),
      pick: () => onAccount(x),
    })),
  ].sort((a, b) => Number(b.stable) - Number(a.stable) || (a.stable ? b.whole - a.whole : 0));
  return (
    <Tray page title={title} stepKey="from" onClose={onClose} onBack={onBack}>
      <View style={{ paddingTop: 12 }}>
        {rows.map((x) => (
          <HoldingRow
            key={x.key}
            logo={tokenLogo(x.symbol)}
            badge={x.badge}
            name={x.symbol}
            sub={`On ${x.place}`}
            spoken={hidden ? 'Hidden' : x.spoken}
            on={x.key === chosen}
            onPress={x.pick}
            right={
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <T size={15} weight="medium">
                  {hidden ? '••••' : x.held}
                </T>
                {x.key === chosen ? <Icon name="check" size={18} color={p.text} /> : null}
              </View>
            }
          />
        ))}
      </View>
    </Tray>
  );
}
