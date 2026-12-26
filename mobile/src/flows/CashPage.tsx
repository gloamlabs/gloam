import { useMemo, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { SmallAmount, spokenAmount } from '@/components/Amount';
import { BalanceHero } from '@/components/BalanceHero';
import { HERO_H } from '@/components/BalanceLines';
import { Button } from '@/components/Button';
import { Fact } from '@/components/Facts';
import { HoldingRow } from '@/components/HoldingRow';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { LINES } from '@/data/balanceLine';
import { kindOf } from '@/data/cash';
import { WEB_TOOLS } from '@/data/flags';
import { MONEY_LIVE } from '@/data/mode';
import { networkNamed } from '@/data/networks';
import { split } from '@/data/split';
import { chainNamed } from '@/money/chains/assets';
import { useMoney } from '@/money/MoneyProvider';
import { PQ_COPY } from '@/money/pq';
import { useRows, type Row } from '@/money/rows';
import { SWAPS_ON_PHONE } from '@/money/swap';
import { usePalette } from '@/theme';

type Props = {
  sealed: boolean;
  onSeal: (v: boolean) => void;
  onClose: () => void;
  onAdd?: () => void;
  onCashOut: () => void;
  onSwap?: () => void;
  onProve?: () => void;
  /** Opens the move to the new vault, offered beside money left in an old vault. */
  onMove?: () => void;
  /** The network Home shows; the page lists that network's cash. All when unset. */
  network?: string;
  /** Opens the choice of one network, or all of them. */
  onNetwork?: () => void;
};

/** Swaps run on the vault networks with real money, and only while new ones are switched on (flags PQ_SWAPS). */
export function useCanSwap(network?: string) {
  const { swapCoins } = useMoney();
  return MONEY_LIVE && WEB_TOOLS && SWAPS_ON_PHONE && (!network || !chainNamed(network)) && Boolean(swapCoins);
}

/**
 * Cash: what can be spent, and where it sits. The lines are the split: each coin on each
 * network has its share of them, and tapping one puts its share in ink. Back, Receive
 * and Send are at its foot, where Home has its base buttons.
 */
export function CashPage({ sealed, onSeal, onClose, onAdd, onCashOut, onSwap, onProve, onMove, network, onNetwork }: Props) {
  const p = usePalette();
  const { height: screen } = useWindowDimensions();
  const hero = Math.round(Math.min(216, Math.max(HERO_H, screen * 0.23)));
  const { proveFunds } = useMoney();
  const canSwap = useCanSwap(network) && Boolean(onSwap);
  const all = useRows().filter((r) => kindOf(r.symbol) === 'cash' && r.usd > 0 && (!network || r.network === network));
  const rows = [...all.filter((r) => !r.old), ...all.filter((r) => r.old)];
  const total = rows.reduce((t, r) => t + r.usd, 0);
  const shares = rows.map((r) => r.usd.toFixed(2)).join();
  const lines = useMemo(() => split(shares ? shares.split(',').map(Number) : [], LINES, hero - 100), [shares, hero]);
  const [picked, setPicked] = useState<string | null>(null);
  const at = Math.max(0, rows.findIndex((r) => r.key === picked));
  const lit = lines.parts[at];
  const row = (r: Row) => (
    <HoldingRow
      key={r.key}
      logo={r.logo}
      badge={networkNamed(r.network).logo}
      name={r.name}
      sub={r.old ? `On ${r.network}, old vault` : `On ${r.network}`}
      spoken={spokenAmount(r.usd, sealed)}
      right={<SmallAmount value={r.usd} sealed={sealed} strong />}
      on={rows[at]?.key === r.key}
      onPress={rows.length > 1 && !sealed ? () => setPicked(r.key) : undefined}
    />
  );
  const old = rows.filter((r) => r.old);
  return (
    <Tray
      page
      title="Cash"
      stepKey="cash"
      onClose={onClose}
      base>
      <View style={{ paddingTop: 18 }}>
        <BalanceHero title="Ready to spend" value={total} sealed={sealed} height={hero} heights={lines.heights} lit={lit ? [lit.from, lit.to] : undefined} onSeal={onSeal} />
        <T size={13} weight="medium" style={{ marginTop: 26, marginBottom: 4 }}>
          {rows.length ? 'Where it sits' : network ? `No cash on ${network} yet` : 'No cash yet'}
        </T>
        {rows.length === 0 && onAdd ? (
          <View style={{ marginTop: 10 }}>
            <Button label="Add money" large onPress={onAdd} />
          </View>
        ) : null}
        {rows.filter((r) => !r.old).map(row)}
        {old.length > 0 ? (
          <View style={{ marginTop: 10, padding: 18, paddingBottom: 8, borderRadius: 20, backgroundColor: p.surface }}>
            <T size={15} weight="medium">
              In the old vault
            </T>
            <T size={13} tone="soft" style={{ marginTop: 2, marginBottom: 6 }}>
              {PQ_COPY.oldVault}
            </T>
            {old.map(row)}
            {onMove ? (
              <View style={{ marginTop: 6, marginBottom: 10 }}>
                <Button label="Move to the new vault" onPress={onMove} />
              </View>
            ) : null}
          </View>
        ) : null}
        <View style={{ marginTop: 10 }}>
          {rows.length > 0 && onAdd ? <Fact label="Add money" value="From a wallet or exchange" onPress={onAdd} /> : null}
          {rows.length > 0 ? <Fact label="Cash out" value="To any wallet" onPress={onCashOut} /> : null}
          {rows.length > 0 && canSwap ? <Fact label="Swap" value="For another coin" onPress={onSwap} /> : null}
          {onNetwork ? <Fact label="Network" value={network ?? 'All networks'} onPress={onNetwork} hint="Shows one network, or all of them" /> : null}
          {rows.length > 0 && MONEY_LIVE && WEB_TOOLS && !(network && chainNamed(network)) && proveFunds && onProve ? <Fact label="Prove your balance" value="" onPress={onProve} /> : null}
        </View>
      </View>
    </Tray>
  );
}
