import { Image } from 'expo-image';
import { View } from 'react-native';

import { SmallAmount } from '@/components/Amount';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { useActivity } from '@/activity';
import { holdings } from '@/data/mock';
import { WEB_TOOLS } from '@/data/flags';
import { MONEY_LIVE } from '@/data/mode';
import { networkNamed } from '@/data/networks';
import { chainNamed } from '@/money/chains/assets';
import { balanceRows, useChains } from '@/money/chains/ChainsProvider';
import { useMoney } from '@/money/MoneyProvider';
import { PQ_COPY } from '@/money/pq';
import { SWAPS_ON_PHONE } from '@/money/swap';
import { tokenLogo } from '@/money/tokenLogo';
import { kindOf, type Kind } from '@/data/cash';
import { usePalette } from '@/theme';

type Row = { key: string; symbol: string; name: string; network: string; logo: number | undefined; usd: number; old: boolean };

/**
 * What the private balance holds, one row per coin, network and vault: the real
 * balance with money live, the sample otherwise. Money left in a network's old
 * vault (from before the post-quantum move) is its own row, listed apart.
 */
export function useRows(): Row[] {
  const money = useMoney();
  const chains = useChains();
  const { coinBalance } = useActivity();
  if (MONEY_LIVE) {
    return balanceRows(money.holdings, chains.holdings)
      .filter((h) => h.usd > 0)
      .sort((a, b) => b.usd - a.usd)
      .map((h) => ({ key: `${h.network}:${h.vault}:${h.symbol}`, symbol: h.symbol, name: h.symbol, network: h.network, logo: tokenLogo(h.symbol), usd: h.usd, old: h.vault === 'old' }));
  }
  return holdings.map((h) => ({ key: h.symbol, symbol: h.symbol, name: h.name, network: h.network, logo: h.logo, usd: coinBalance(h.symbol), old: false }));
}

function CoinRow({ h, first, sealed }: { h: Row; first: boolean; sealed: boolean }) {
  const p = usePalette();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 14,
        paddingVertical: 14,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: p.line,
      }}>
      <View>
        {h.logo ? (
          <Image source={h.logo} style={{ width: 40, height: 40, borderRadius: 20 }} accessibilityLabel={h.symbol} />
        ) : (
          <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' }}>
            <T size={12} weight="medium">
              {h.symbol.slice(0, 4)}
            </T>
          </View>
        )}
        <Image source={networkNamed(h.network).logo} style={{ position: 'absolute', right: -3, bottom: -3, width: 16, height: 16, borderRadius: 5, borderWidth: 1.5, borderColor: p.bg }} />
      </View>
      <View style={{ flex: 1 }}>
        <T size={15} weight="medium">
          {h.name}
        </T>
        <T size={13} tone="soft">
          {h.old ? `On ${h.network}, old vault` : `On ${h.network}`}
        </T>
      </View>
      <SmallAmount value={h.usd} sealed={sealed} />
    </View>
  );
}

/** What makes up one part of the private balance (the cash, or the other coins), and the way out. */
export function BalanceTray({
  kind,
  sealed,
  onClose,
  onCashOut,
  onSend,
  onSwap,
  onProve,
  onMove,
  network,
  onNetwork,
}: {
  /** The part shown. */
  kind: Kind;
  sealed: boolean;
  onClose: () => void;
  onCashOut: () => void;
  onSend: () => void;
  onSwap?: () => void;
  onProve?: () => void;
  /** Opens the move to the new vault, offered beside money left in an old vault. */
  onMove?: () => void;
  /** The network Home shows; the tray lists that network's coins, as the balance above it counts them. All when unset. */
  network?: string;
  /** Opens the choice of one network, or all of them. */
  onNetwork?: () => void;
}) {
  const p = usePalette();
  const rows = useRows().filter((r) => kindOf(r.symbol) === kind && (!network || r.network === network));
  // Swaps and balance proofs run on the vault networks, never from an account on a chain of its own.
  const vaultNet = !network || !chainNamed(network);
  const current = rows.filter((r) => !r.old);
  const old = rows.filter((r) => r.old);
  const { swapCoins, proveFunds } = useMoney();
  // Private swaps with real money only (the sample has none), and only while new swaps are switched on (flags PQ_SWAPS).
  const canSwap = MONEY_LIVE && WEB_TOOLS && SWAPS_ON_PHONE && vaultNet && Boolean(swapCoins) && Boolean(onSwap);
  return (
    <Tray title={kind === 'cash' ? 'Cash' : 'Invest'} stepKey="balance" onClose={onClose}>
      <View style={{ paddingTop: 12 }}>
        <View style={{ marginTop: 6 }}>
          {rows.length === 0 ? (
            <T size={14} tone="soft" style={{ paddingVertical: 14 }}>
              {network ? `No cash on ${network} yet.` : 'No cash yet. Add money and it shows here.'}
            </T>
          ) : null}
          {current.map((h, i) => (
            <CoinRow key={h.key} h={h} first={i === 0} sealed={sealed} />
          ))}
          {old.length > 0 ? (
            <View style={{ marginTop: current.length ? 18 : 4, padding: 16, paddingBottom: 4, borderRadius: 20, backgroundColor: p.surface }}>
              <T size={16} weight="medium">
                In the old vault
              </T>
              <T size={14} tone="soft" style={{ marginTop: 2 }}>
                {PQ_COPY.oldVault}
              </T>
              <View style={{ marginTop: 6 }}>
                {old.map((h, i) => (
                  <CoinRow key={h.key} h={h} first={i === 0} sealed={sealed} />
                ))}
              </View>
              {onMove ? (
                <View style={{ marginBottom: 12 }}>
                  <Button label="Move to the new vault" onPress={onMove} />
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
        {onNetwork ? (
          <Press
            haptic="select"
            scaleTo={0.985}
            onPress={onNetwork}
            accessibilityLabel={`Network, ${network ?? 'All networks'}`}
            accessibilityHint="Shows one network, or all of them"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 56, borderTopWidth: 1, borderTopColor: p.line }}>
            <T size={14} tone="soft" style={{ flex: 1 }}>
              Network
            </T>
            <T size={14} weight="medium">
              {network ?? 'All networks'}
            </T>
            <Icon name="chevron" size={16} color={p.textSoft} />
          </Press>
        ) : null}
        <View style={{ marginTop: 10, flexDirection: 'row', gap: 10 }}>
          {rows.length > 0 && canSwap ? <Button label="Swap" kind="secondary" icon="exchange" flex onPress={onSwap!} /> : null}
          {rows.length > 0 ? <Button label="Cash out" kind="secondary" flex onPress={onCashOut} /> : null}
          {rows.length > 0 ? <Button label="Send" flex onPress={onSend} /> : null}
        </View>
        {rows.length > 0 && MONEY_LIVE && WEB_TOOLS && vaultNet && proveFunds && onProve ? (
          <View style={{ marginTop: 4 }}>
            <Button label="Prove your balance" kind="quiet" icon="seal" onPress={onProve} />
          </View>
        ) : null}
      </View>
    </Tray>
  );
}
