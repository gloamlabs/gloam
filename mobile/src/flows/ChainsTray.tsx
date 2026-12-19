import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useState } from 'react';
import { TextInput, View } from 'react-native';

import { Button } from '@/components/Button';
import { LineLoader } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { networkNamed } from '@/data/networks';
import { CHAIN_ASSETS, CHAIN_NETWORK } from '@/money/chains/assets';
import { useChains, type ChainAccount } from '@/money/chains/ChainsProvider';
import type { ChainKey } from '@/money/chains/keys';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

/** Base units as a short decimal: two places for dollars, up to six for the rest, no trailing zeros past two. */
function amountText(units: bigint, decimals: number, stable: boolean): string {
  const scale = 10n ** BigInt(decimals);
  const whole = units / scale;
  const keep = stable ? 2 : Math.min(6, decimals);
  const frac = ((units % scale) * 10n ** BigInt(keep)) / scale;
  let f = frac.toString().padStart(keep, '0');
  if (!stable) f = f.replace(/0+$/, '').padEnd(2, '0');
  return `${whole.toLocaleString('en-US')}.${f}`;
}

const short = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

function AccountRow({ a, first, sealed }: { a: ChainAccount; first: boolean; sealed: boolean }) {
  const p = usePalette();
  const held = CHAIN_ASSETS[a.chain].filter((x) => (a.balances[x.id] ?? 0n) > 0n);
  const waiting = CHAIN_ASSETS[a.chain].filter((x) => (a.waiting?.[x.id] ?? 0n) > 0n);
  const hide = (s: string) => (sealed ? '••••' : s);
  return (
    <View style={{ flexDirection: 'row', gap: 14, paddingVertical: 14, borderTopWidth: first ? 0 : 1, borderTopColor: p.line }}>
      <Image source={networkNamed(CHAIN_NETWORK[a.chain]).logo} style={{ width: 36, height: 36, borderRadius: 11 }} accessibilityLabel={CHAIN_NETWORK[a.chain]} />
      <View style={{ flex: 1, gap: 2 }}>
        <T size={16}>{a.address ? short(a.address) : CHAIN_NETWORK[a.chain]}</T>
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
          <T key={`w-${x.id}`} size={13} tone="faint">
            {hide(amountText(a.waiting?.[x.id] ?? 0n, x.decimals, x.stable))} {x.symbol} at the account, not private yet
          </T>
        ))}
        {a.error && a.readAt ? <T size={13} tone="faint">Showing the last read. {a.error}</T> : null}
      </View>
    </View>
  );
}

/**
 * The Solana and Starknet private accounts open on this phone, and a way to open
 * one with its backup code. Reading only: nothing here pays, adds or cashes out.
 */
export function ChainsTray({ onClose }: { onClose: () => void }) {
  const p = usePalette();
  const chains = useChains();
  const { hidden } = useSession();
  const [step, setStep] = useState<'list' | 'code'>(chains.accounts.length || chains.status === 'reading' ? 'list' : 'code');
  const [chain, setChain] = useState<ChainKey>('solana');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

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
      <Tray title="Open with a backup code" stepKey="code" onClose={busy ? () => {} : onClose} onBack={chains.accounts.length && !busy ? () => setStep('list') : undefined} locked={busy}>
        <View style={{ paddingTop: 10, gap: 14 }}>
          <T size={15} tone="soft">The 32-character code gloam.trade showed when you made the account. It stays on this phone.</T>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {(['solana', 'starknet'] as const).map((c) => (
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
          <Button label={busy ? 'Opening' : 'Open account'} busy={busy} onPress={() => void open()} />
        </View>
      </Tray>
    );
  }

  return (
    <Tray title="Solana and Starknet" stepKey="list" onClose={onClose}>
      <View style={{ paddingTop: 6 }}>
        {chains.status === 'reading' && !chains.accounts.length ? <LineLoader style={{ marginVertical: 18 }} /> : null}
        {chains.accounts.map((a, i) => (
          <AccountRow key={a.id} a={a} first={i === 0} sealed={hidden} />
        ))}
        {chains.status === 'reading' && chains.accounts.length ? <LineLoader style={{ marginTop: 4 }} /> : null}
      </View>
      <View style={{ gap: 12, paddingTop: 14 }}>
        <T size={13} tone="faint">To pay or cash out from these accounts, use gloam.trade for now.</T>
        <Button label="Open with a backup code" kind="secondary" onPress={() => setStep('code')} />
      </View>
    </Tray>
  );
}
