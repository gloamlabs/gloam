import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useState } from 'react';
import { TextInput, View } from 'react-native';

import { Button } from '@/components/Button';
import { Lead } from '@/components/Lead';
import { Skeleton } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { networkNamed } from '@/data/networks';
import { ChainAddFlow } from '@/flows/ChainAddFlow';
import { ChainSendFlow, type ChainSendMode } from '@/flows/ChainSendFlow';
import { AcceptPayment } from '@/flows/AcceptPayment';
import { CHAIN_ASSETS, CHAIN_NETWORK, chainList } from '@/money/chains/assets';
import { useChains, type ChainAccount } from '@/money/chains/ChainsProvider';
import type { ChainKey } from '@/money/chains/keys';
import { shortAddress as short, unitsText as amountText } from '@/money/chains/rules';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

function AccountRow({ a, first, sealed, onMove }: { a: ChainAccount; first: boolean; sealed: boolean; onMove: (mode: ChainSendMode | 'add') => void }) {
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
              {hide(amountText(a.waiting?.[x.id] ?? 0n, x.decimals, x.stable))} {x.symbol} at the account, not private yet
            </T>
          ))}
          {incoming.length ? (
            <T size={13} tone="soft">
              {hide(amountText(incoming.reduce((s, x) => s + x.amount, 0n), dollar.decimals, dollar.stable))} {dollar.symbol} waiting for you to accept
            </T>
          ) : null}
          {a.error && a.readAt ? <T size={13} tone="soft">Showing the last read. {a.error}</T> : null}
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
      {a.chain === 'starknet' && waiting.length && a.address ? (
        <View style={{ paddingLeft: 50 }}>
          <Button label="Add privately" kind={held.length ? 'secondary' : 'primary'} onPress={() => onMove('add')} />
        </View>
      ) : null}
    </View>
  );
}

/**
 * The private accounts open on this phone on chains of their own (Solana, Starknet, Stellar), a way to open
 * one with its backup code, and Send and Cash out from each one that holds
 * something (ChainSendFlow), and Add privately for USDC that sits on a Starknet
 * account's own address (ChainAddFlow). Adding from a public wallet is on gloam.trade;
 * accounts open there come with Add this phone (`onAddPhone`, money/chains/codes
 * keptSeeds), which this offers before a code.
 */
export function ChainsTray({ onClose, onAddPhone }: { onClose: () => void; onAddPhone?: () => void }) {
  const p = usePalette();
  const chains = useChains();
  const { hidden } = useSession();
  const [step, setStep] = useState<'list' | 'code'>(chains.accounts.length || chains.status === 'reading' || onAddPhone ? 'list' : 'code');
  const [chain, setChain] = useState<ChainKey>('solana');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The sheet keeps the account as it read when it opened, until it closes.
  const [moving, setMoving] = useState<{ account: ChainAccount; mode: ChainSendMode | 'add' } | null>(null);

  const open = async () => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await chains.addCode(chain, code);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setCode('');
      setStep('list');
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  if (step === 'code') {
    return (
      <Tray page title="Backup code" stepKey="code" onClose={busy ? () => {} : onClose} onBack={(chains.accounts.length || onAddPhone) && !busy ? () => setStep('list') : undefined} locked={busy} footer={<Button label={busy ? 'Opening' : 'Open account'} large busy={busy} onPress={() => void open()} />}>
        <Lead title={'Open it with\nyour code'} sub="The 32-character code gloam.trade showed when you made the account. It stays on this phone." />
        <View style={{ gap: 14 }}>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {chains.open.map((c) => (
              <Press
                key={c}
                haptic="select"
                disabled={busy}
                onPress={() => {
                  setChain(c);
                  setProblem(null);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: chain === c }}
                style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, height: 44, borderRadius: 14, backgroundColor: chain === c ? p.surface : 'transparent', borderWidth: 1, borderColor: chain === c ? p.surface : p.line }}>
                <Image source={networkNamed(CHAIN_NETWORK[c]).logo} style={{ width: 20, height: 20, borderRadius: 6 }} />
                <T size={14} weight={chain === c ? 'medium' : 'regular'}>{CHAIN_NETWORK[c]}</T>
              </Press>
            ))}
          </View>
          <View style={{ minHeight: 56, borderRadius: 16, backgroundColor: p.surface, justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 10 }}>
            <TextInput
              maxFontSizeMultiplier={1.4}
              value={code}
              editable={!busy}
              onChangeText={(v) => {
                setCode(v.toUpperCase());
                setProblem(null);
              }}
              placeholder="XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX"
              placeholderTextColor={p.textFaint}
              autoCapitalize="characters"
              autoCorrect={false}
              autoComplete="off"
              importantForAutofill="no"
              spellCheck={false}
              multiline
              returnKeyType="done"
              blurOnSubmit
              onSubmitEditing={() => void open()}
              accessibilityLabel={`${CHAIN_NETWORK[chain]} backup code`}
              style={{ fontFamily: font.regular, fontSize: 16, letterSpacing: 0.5, color: p.text }}
            />
          </View>
          {problem ? (
            <T size={14} accessibilityRole="alert">
              {problem}
            </T>
          ) : null}
        </View>
      </Tray>
    );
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
      footer={
        <View style={{ gap: 10 }}>
          {onAddPhone ? <Button label="Bring from gloam.trade" large kind={empty ? 'primary' : 'secondary'} onPress={onAddPhone} /> : null}
          <Button label="Open with a backup code" large kind="secondary" onPress={() => setStep('code')} />
        </View>
      }>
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
          <AccountRow key={a.id} a={a} first={i === 0} sealed={hidden} onMove={(mode) => setMoving({ account: a, mode })} />
        ))}
        {empty ? (
          <Lead title={'No accounts\nhere yet'} sub={onAddPhone ? 'Opened them on gloam.trade? Add this phone brings them here.' : 'Open one with the backup code gloam.trade showed you.'} />
        ) : (
          <T size={13} tone="soft" style={{ marginTop: 14 }}>
            To add from a public wallet, use gloam.trade.
          </T>
        )}
      </View>
    </Tray>
  );
}
