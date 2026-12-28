import { Image } from 'expo-image';
import { useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { Lead } from '@/components/Lead';
import { Skeleton } from '@/components/Loaders';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { networkNamed } from '@/data/networks';
import { ChainAddFlow } from '@/flows/ChainAddFlow';
import { ChainSendFlow, type ChainSendMode } from '@/flows/ChainSendFlow';
import { AcceptPayment } from '@/flows/AcceptPayment';
import { OpenChainAccount } from '@/flows/OpenChainAccount';
import { CHAIN_ASSETS, CHAIN_NETWORK, chainList } from '@/money/chains/assets';
import { useBringing } from '@/money/chains/BringInProvider';
import { useChains, type ChainAccount } from '@/money/chains/ChainsProvider';
import { shortAddress as short, unitsText as amountText } from '@/money/chains/rules';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

function AccountRow({ a, first, sealed, coming, onMove }: { a: ChainAccount; first: boolean; sealed: boolean; /** What landed there is being made private by itself. */ coming: boolean; onMove: (mode: ChainSendMode | 'add') => void }) {
  const p = usePalette();
  const held = CHAIN_ASSETS[a.chain].filter((x) => (a.balances[x.id] ?? 0n) > 0n);
  const waiting = CHAIN_ASSETS[a.chain].filter((x) => (a.waiting?.[x.id] ?? 0n) > 0n);
  const incoming = a.incoming ?? [];
  const [dollar] = CHAIN_ASSETS[a.chain];
  const hide = (s: string) => (sealed ? '••••' : s);
  return (
    <View style={{ gap: 12, paddingVertical: 14, borderTopWidth: first ? 0 : 1, borderTopColor: p.line }}>
      <View style={{ flexDirection: 'row', gap: 14 }}>
        <Image source={networkNamed(CHAIN_NETWORK[a.chain]).logo} style={{ width: 36, height: 36, borderRadius: 11 }} accessibilityLabel={CHAIN_NETWORK[a.chain]} />
        <View style={{ flex: 1, gap: 2 }}>
          <T size={15} weight="medium">{a.address ? short(a.address) : CHAIN_NETWORK[a.chain]}</T>
          {a.error && !a.readAt ? (
            <T size={14} tone="soft">{a.error}</T>
          ) : held.length ? (
            held.map((x) => (
              <T key={x.id} size={14} tone="soft">
                {hide(amountText(a.balances[x.id] ?? 0n, x.decimals, x.stable))} {x.symbol}
              </T>
            ))
          ) : (
            <T size={14} tone="soft">Nothing private yet</T>
          )}
          {waiting.map((x) => (
            <T key={`w-${x.id}`} size={13} tone="soft">
              {hide(amountText(a.waiting?.[x.id] ?? 0n, x.decimals, x.stable))} {x.symbol} at the account, {coming ? 'being made private' : 'not private yet'}
            </T>
          ))}
          {incoming.length ? (
            <T size={13} tone="soft">
              {hide(amountText(incoming.reduce((s, x) => s + x.amount, 0n), dollar.decimals, dollar.stable))} {dollar.symbol} waiting for you to accept
            </T>
          ) : null}
          {a.error && a.readAt ? <T size={13} tone="soft">Showing the last read. {a.error}</T> : null}
          {a.source === 'browser' ? null : (
            <T size={13} tone="soft">{a.source === 'backup' ? 'Kept in your backup' : 'Opens on another phone with its code'}</T>
          )}
        </View>
      </View>
      {held.length && a.address ? (
        <View style={{ flexDirection: 'row', gap: 10, paddingLeft: 50 }}>
          <Button label="Send" kind="secondary" flex onPress={() => onMove('send')} />
          <Button label="Cash out" kind="secondary" flex onPress={() => onMove('cashout')} />
        </View>
      ) : null}
      {incoming.length && a.address ? (
        <View style={{ paddingLeft: 50 }}>
          <AcceptPayment key={incoming.map((x) => x.id).join()} account={a.id} payments={incoming.map((x) => x.id)} label={incoming.length > 1 ? `Accept ${incoming.length} payments` : 'Accept'} />
        </View>
      ) : null}
      {a.chain === 'starknet' && waiting.length && a.address && !coming ? (
        <View style={{ paddingLeft: 50 }}>
          <Button label="Make it private" kind={held.length ? 'secondary' : 'primary'} onPress={() => onMove('add')} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * The private accounts open on this phone on chains of their own (Solana, Starknet, Stellar), a way
 * to open one more (OpenChainAccount), Send and Cash out from each one that holds something
 * (ChainSendFlow), and Make it private for USDC that sits on a Starknet account's own address
 * (ChainAddFlow).
 */
export function ChainsTray({ onClose, onAddPhone }: { onClose: () => void; onAddPhone?: () => void }) {
  const chains = useChains();
  const bringing = useBringing();
  const { hidden } = useSession();
  const [step, setStep] = useState<'list' | 'open'>(chains.accounts.length || chains.status === 'reading' ? 'list' : 'open');
  // The sheet keeps the account as it read when it opened, until it closes.
  const [moving, setMoving] = useState<{ account: ChainAccount; mode: ChainSendMode | 'add' } | null>(null);

  if (step === 'open') {
    const listed = chains.accounts.length > 0 || chains.status === 'reading';
    return <OpenChainAccount onClose={onClose} onBack={listed ? () => setStep('list') : undefined} onAddPhone={onAddPhone} onOpened={() => setStep('list')} />;
  }

  if (moving?.mode === 'add') return <ChainAddFlow account={moving.account} onClose={() => setMoving(null)} />;
  if (moving) return <ChainSendFlow account={moving.account} mode={moving.mode} onClose={() => setMoving(null)} />;

  const empty = !chains.accounts.length && chains.status !== 'reading';

  return (
    <Tray
      page
      title={chainList(chains.open)}
      stepKey="list"
      onClose={onClose}
      footer={<Button label="Open another" large kind="secondary" onPress={() => setStep('open')} />}>
      <View style={{ paddingTop: 8 }}>
        {chains.status === 'reading' && !chains.accounts.length ? (
          <View accessible accessibilityLabel="Loading accounts" style={{ flexDirection: 'row', gap: 14, paddingVertical: 14 }}>
            <Skeleton width={36} height={36} radius={11} />
            <View style={{ flex: 1, gap: 8, paddingTop: 2 }}>
              <Skeleton width="46%" height={14} radius={6} />
              <Skeleton width="30%" height={12} radius={6} />
            </View>
          </View>
        ) : null}
        {chains.accounts.map((a, i) => (
          <AccountRow coming={bringing.has(a.id)} key={a.id} a={a} first={i === 0} sealed={hidden} onMove={(mode) => setMoving({ account: a, mode })} />
        ))}
        {empty ? <Lead title={'No accounts\nhere yet'} sub="Open one, and it stays on this phone." /> : null}
      </View>
    </Tray>
  );
}
