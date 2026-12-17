import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Linking, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuth } from '@/auth/Auth';
import { NETWORKS } from '@/data/networks';
import { ALL, NetworkStack, NetworkTray } from '@/flows/NetworkTray';
import { useActivity } from '@/activity';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';
import { Amount, SmallAmount } from './Amount';
import { Button } from './Button';
import { Glow } from './Glow';
import { Icon } from './Icon';
import { Press } from './Press';
import { T } from './T';
import { goTab } from './TabBar';

// Mounted per authenticated wallet. Cancel pending reads when leaving Home.
export function SavedHome({ onClose }: { onClose?: () => void }) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const { address, readBalance, createView } = useAuth();
  const { hidden, setHidden, prefs } = useSession();
  const [net, choose] = useState(ALL);
  const [picker, show] = useState(false);
  const { saved, save } = useActivity();
  const [busy, wait] = useState(false);
  const [error, report] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);

  const [syncing, setSyncing] = useState(false);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => { stop.current?.(); }, []);

  async function sync() {
    if (!createView || request.current || stop.current) return;
    setSyncing(true);
    report('');
    let closed = false;
    let view: Awaited<ReturnType<typeof createView>> | undefined;
    let listener: ReturnType<typeof Linking.addEventListener> | undefined;
    const finish = (message = '') => {
      if (closed) return;
      stop.current?.();
      setSyncing(false);
      report(message);
    };
    const timer = setTimeout(() => finish('Sync timed out. Start again from this phone.'), 180000);
    stop.current = () => {
      closed = true;
      clearTimeout(timer);
      listener?.remove();
      view?.close();
      stop.current = null;
    };
    try {
      if (prefs.faceId && !(await confirmWithBiometrics('Sync your private balance'))) return finish();
      if (closed) return;
      view = await createView();
      if (closed) return view.close();
      listener = Linking.addEventListener('url', ({ url }) => {
        try {
          const snapshot = view?.receive(url.replace('gloam://balance-sync/#', 'gloam://balance-sync#'));
          if (!snapshot || closed) return;
          save(snapshot);
          choose(ALL);
          finish();
        } catch {
          finish('Couldn’t verify this view. Make sure both wallets match and start again.');
        }
      });
      await Linking.openURL(view.url);
    } catch { finish('Couldn’t start sync. Check your sign-in and connection.'); }
  }

  async function load() {
    if (!readBalance || request.current || stop.current) return;
    const task = new AbortController();
    request.current = task;
    wait(true);
    report('');
    const timeout = setTimeout(() => {
      if (request.current !== task) return;
      task.abort();
      request.current = null;
      wait(false);
      report('The backup took too long to open. Please retry.');
    }, 45000);
    try {
      if (prefs.faceId && !(await confirmWithBiometrics('View your private balance'))) return;
      if (task.signal.aborted) return;
      const result = await readBalance(task.signal);
      if (task.signal.aborted) return;
      if (!result) {
        save(undefined);
        report('No wallet backup found. Use Sync from web in the browser that shows your balance.');
      } else if (result.owner === address) {
        save(result);
      }
    } catch {
      if (!task.signal.aborted) report('Couldn’t open your latest backup. Check your connection or sign in again.');
    } finally {
      clearTimeout(timeout);
      if (request.current === task) {
        request.current = null;
        wait(false);
      }
    }
  }

  const totals: Partial<Record<string, number>> = {};
  for (const line of saved?.lines ?? []) {
    if (line.usd == null) continue;
    for (const name of [ALL, line.network]) totals[name] = (totals[name] ?? 0) + line.usd;
  }
  const amount = totals[net];
  const rows = saved?.lines.filter(line => net === ALL || net === line.network) ?? [];
  const selected = NETWORKS.find(n => n.name === net);
  const unsupported = net === 'Starknet' || net === 'Solana';
  const circle = { width: 44, height: 44, borderRadius: 22, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center' } as const;
  return (
    <View style={{ flex: 1, backgroundColor: p.bg }}>
      <Glow height={520} />
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 10, paddingBottom: 140, paddingHorizontal: 22 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          {onClose && <Press onPress={onClose} accessibilityLabel="Back to wallet" style={{ minHeight: 44, justifyContent: 'center', paddingRight: 8 }}><T size={15} weight="medium">Back</T></Press>}
          <Press onPress={() => show(true)} accessibilityLabel={'Choose network, ' + net}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, minHeight: 44, borderRadius: 22, backgroundColor: p.surface, flexShrink: 1 }}>
            {selected ? <Image source={selected.logo} style={{ width: 24, height: 24 }} /> : <NetworkStack size={22} />}
            <T size={14} weight="medium" style={{ flexShrink: 1 }}>{net}</T>
            <View style={{ transform: [{ rotate: '90deg' }] }}><Icon name="chevron" size={14} color={p.textSoft} /></View>
          </Press>
          <View style={{ flex: 1 }} />
          <Press style={circle} onPress={() => setHidden(!hidden)} accessibilityLabel={hidden ? 'Show amounts' : 'Hide amounts'}>
            <Icon name={hidden ? 'eyeOff' : 'eye'} color={p.text} />
          </Press>
          <Press style={circle} onPress={() => goTab('/settings')} accessibilityLabel="Settings"><Icon name="gear" color={p.text} /></Press>
        </View>
        <View style={{ marginTop: 40, gap: 10 }}>
          <T size={15} tone="soft">{saved?.partial ? 'Private balance · partial estimate' : 'Private balance'}</T>
          {amount != null ? <Amount value={amount} sealed={hidden} size={amount >= 100000 ? 38 : 52} /> :
            <T size={28} weight="medium">{unsupported ? 'Available on web' : busy ? 'Opening backup…' : saved ? rows.length ? 'Price unavailable' : 'No saved holdings' : error ? 'Balance unavailable' : 'Sync your balance'}</T>}
          {address && <T size={14} tone="soft">{address.slice(0, 8)}…{address.slice(-6)}</T>}
          {saved && <T size={14} tone="soft">{saved.fromWeb ? 'Synced' : 'Saved'} {new Date(saved.savedAt).toLocaleString()} · Read only</T>}
          {error && <T announce size={15}>{error}</T>}
          <T tone="soft" size={15}>
            {unsupported ? net + ' balances aren’t included in this backup.' : saved
              ? saved.fromWeb ? 'This is your web balance at the time of sync. Sync again after payments.' : 'Based on saved notes. Recent payments may be missing. Check gloam.trade before spending.'
              : !readBalance ? 'Waiting for your signed-in wallet. If this persists, sign in again.'
              : 'Sync the amounts you see on gloam.trade. Your app and browser each sign a one-time message. No funds move.'}
          </T>
        </View>
        <View style={{ marginTop: 24, gap: 8 }}>
          {!unsupported && createView && !busy && (syncing ? <>
            <T size={15} announce>In your browser, tap Send balance to my app. This request expires in 3 minutes.</T>
            <Button kind="secondary" label="Cancel sync" onPress={() => { stop.current?.(); setSyncing(false); }} />
          </> : <Button label="Sync from web" onPress={sync} />)}
          {!unsupported && !syncing && readBalance && !saved?.fromWeb && <Button kind="secondary" label={busy ? 'Loading balance…' : saved ? 'Refresh wallet backup' : 'Load wallet backup'} busy={busy} onPress={load} />}
          <Button kind="quiet" label="Open gloam.trade" onPress={() => void Linking.openURL('https://gloam.trade/app')} />
        </View>
        {saved && !unsupported && <View style={{ marginTop: 26, gap: 12 }}>
          <T size={19} weight="medium">{saved.fromWeb ? 'Holdings' : 'Saved holdings'}</T>
          {rows.map(line => (
            <View key={line.network + '/' + line.symbol} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: p.line }}>
              <Image source={NETWORKS.find(n => n.name === line.network)?.logo} style={{ width: 32, height: 32, borderRadius: 8 }} />
              <View style={{ flex: 1, gap: 3 }}>
                <T weight="medium">{hidden ? line.symbol : line.quantity + ' ' + line.symbol}</T>
                <T tone="soft" size={14}>{line.network}</T>
              </View>
              {line.usd != null ? <SmallAmount value={line.usd} sealed={hidden} /> : <T size={13} tone="soft">Unpriced</T>}
            </View>
          ))}
          {saved.partial && <T size={14} tone="soft">Some assets couldn’t be identified or priced and are excluded from the estimate.</T>}
          <T size={14} tone="soft">Solana and Starknet balances are separate on the web.</T>
        </View>}
        {process.env.EXPO_PUBLIC_STELLAR_TESTNET === '1' && (
          <View style={{ marginTop: 20 }}><Button icon="globe" kind="quiet" label="Stellar testnet wallet" onPress={() => router.push('/stellar')} /></View>
        )}
      </ScrollView>
      {picker && <NetworkTray balances={totals} value={net} sealed={hidden} onClose={() => show(false)} onPick={name => { choose(name); show(false); }} />}
    </View>
  );
}
