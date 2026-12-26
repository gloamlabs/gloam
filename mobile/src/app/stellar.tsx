import * as Clipboard from 'expo-clipboard';
import { Redirect, router } from 'expo-router';
import { useState } from 'react';
import { StellarForm, StellarInput } from '@/components/StellarForm';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '@/auth/Auth';
import { StellarPrivatePanel } from '@/components/StellarPrivatePanel';
import { Button } from '@/components/Button';
import { T } from '@/components/T';
import type { StellarAccess } from '@/lib/stellarAccess';
import { useStellarWallet } from '@/lib/useStellarWallet';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

export default function Stellar() {
  const { stellar, live, signedIn } = useAuth();
  const { onboarded } = useSession();
  if (process.env.EXPO_PUBLIC_STELLAR_TESTNET !== '1') return <Redirect href="/settings" />;
  if (!onboarded || (live && signedIn !== true)) return <Redirect href="/" />;
  return <Wallet key={stellar?.id ?? 'public'} session={stellar ?? null} />;
}

function Wallet({ session }: { session: StellarAccess | null }) {
  const p = usePalette();
  const { prefs } = useSession();
  const insets = useSafeAreaInsets();
  const { view, error, busy, embedded, watch, disconnect, refresh, fund, trust } = useStellarWallet(session);
  const [input, setInput] = useState('');
  const [copy, setCopy] = useState('Copy address');

  return (
    <StellarForm
      keyboardShouldPersistTaps="handled"
      style={{ backgroundColor: p.bg }}
      contentContainerStyle={{ paddingTop: insets.top + 8, paddingBottom: insets.bottom + 32, paddingHorizontal: 22, gap: 20 }}>
      <View style={{ alignSelf: 'flex-start' }}>
        <Button kind="quiet" label="Back" onPress={() => router.canGoBack() ? router.back() : router.replace('/settings')} />
      </View>
      <View style={{ gap: 6 }}>
        <T size={28} weight="medium">Stellar testnet</T>
        <T tone="soft">This public wallet is separate from your private balance. Only use test funds.</T>
      </View>
      {!view ? (
        <>
          {session ? (
            <>
              <Button label="Open with Gloam" busy={!!busy} onPress={embedded} />
              <T size={14} tone="soft">This adds a Stellar account to your Gloam wallet if needed.</T>
            </>
          ) : <T tone="soft">Viewing only. Signing requires a signed-in Gloam wallet in the native app.</T>}
          <View style={{ gap: 12, borderTopWidth: 1, borderColor: p.line, paddingTop: 20 }}>
            <T weight="medium">View a public address</T>
            <StellarInput
              accessibilityLabel="Stellar public address" autoCapitalize="none" autoCorrect={false} autoComplete="off"
              placeholder="G… public address only" placeholderTextColor={p.textSoft}
              style={{ color: p.text, fontSize: 16, padding: 16, borderRadius: 16, backgroundColor: p.surface }}
              value={input} onChangeText={setInput} />
            <T tone="soft" size={14}>Never enter a secret key or recovery phrase.</T>
            <Button label="View balances" kind="secondary" busy={!!busy} onPress={() => { void watch(input); setInput(''); }} />
          </View>
        </>
      ) : (
        <>
          <View style={{ padding: 18, gap: 14, backgroundColor: p.surface, borderRadius: 22 }}>
            <T weight="medium">{view.kind} · Public address</T>
            <T selectable size={15} tone="soft">{view.address}</T>
            <Button kind="quiet" label={copy} onPress={async () => {
              try { setCopy(await Clipboard.setStringAsync(view.address) ? 'Copied' : 'Select to copy'); }
              catch { setCopy('Select to copy'); }
            }} />
          </View>
          {view.funds ? (['xlm', 'usdc'] as const).map(symbol => (
            <View key={symbol} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
              <T>{symbol.toUpperCase()}</T>
              <T size={22}>{view.funds?.[symbol] ?? 'Not enabled'}</T>
            </View>
          )) : null}
          {view.funds === null ? (
            <>
              <T tone="soft">This account hasn’t been activated on testnet.</T>
              {view.kind === 'Gloam' ? <Button label="Get test XLM from Friendbot" busy={!!busy} onPress={fund} /> : null}
            </>
          ) : null}
          {view.kind === 'Gloam' && view.funds?.usdc === null ? (
            <>
              <T tone="soft">Signing adds a USDC trustline. It reserves 0.5 test XLM and pays a 0.00001 test XLM network fee.</T>
              <Button label="Sign to enable test USDC" busy={!!busy} onPress={async () => {
                if (!prefs.faceId || await confirmWithBiometrics('Enable test USDC on Stellar')) await trust();
              }} />
            </>
          ) : null}
          <Button kind="secondary" label="Refresh" busy={!!busy} onPress={refresh} />
          <Button kind="quiet" label="Disconnect" onPress={() => { disconnect(); setCopy('Copy address'); }} />
        </>
      )}
      {view?.kind === 'Gloam' && session && view.funds ? (
        <StellarPrivatePanel key={view.address} address={view.address} funds={view.funds} session={session} refresh={refresh} />
      ) : null}
      {busy ? <T announce tone="soft">{busy}</T> : null}
      {error ? <T announce tone="danger">{error}</T> : null}
    </StellarForm>
  );
}
