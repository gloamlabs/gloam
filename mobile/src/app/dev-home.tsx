/**
 * Home, History or Settings on sample money, for looking at them in a debug
 * build: the real screen, with a stand-in session, sign-in and balance
 * (gloam://dev-home, ?screen=history or ?screen=settings; ?partway=1 adds a payment
 * that stopped partway; ?day=empty, new, moved, opening, offline, stale or arriving for the days that aren't
 * ordinary; ?day=cash for one that holds no other coin; ?last=1 with opening, or with chains=reading, for the last balance shown meanwhile; ?hide=1 closes the glass; ?chains=reading, failed, read or sent for Solana and Starknet accounts still loading, one that failed, both in, or money sent to one that isn't private yet; ?net=<network> looks at one; ?open=cash|earn|invest|payroll starts on that page, for Settings ?open=security, recovery, look and so on, for ?screen=welcome one of its steps, for history a payment's id, which opens its receipt; ?lock=1 puts the lock's glass over it, and Unlock lifts it). Nothing here reaches a chain
 * or reads a backup. Debug builds, or a test build made with
 * EXPO_PUBLIC_DEV_TOOLS=1 (never a store build).
 */
import { Redirect, Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { LogBox } from 'react-native';

import { ActivityPreview, ActivityProvider } from '@/activity';
import History from '@/app/history';
import Home from '@/app/index';
import Settings from '@/app/settings';
import Welcome from '@/app/welcome';
import { AuthPreview } from '@/auth/Auth';
import { Button } from '@/components/Button';
import { GlassCover } from '@/components/GlassCover';
import { TabBar } from '@/components/TabBar';
import { activity, sampleTrack } from '@/data/mock';
import { ChainsPreview, type Chains } from '@/money/chains/ChainsProvider';
import { MoneyPreview } from '@/money/MoneyProvider';
import type { PaymentRunView } from '@/money/multiSend';
import type { SentLink } from '@/money/spend';
import { SessionPreview } from '@/session';

const NET: Record<string, string> = { USDC: 'Base', USDT: 'BNB Chain', USDG: 'Robinhood Chain' };

const holdings = [
  { symbol: 'USDC', network: 'Base', chainId: 8453, vault: 'new' as const, usd: 1568.4, notes: 3 },
  { symbol: 'ETH', network: 'Base', chainId: 8453, vault: 'new' as const, usd: 842.1, notes: 1, units: 0.5349 },
  { symbol: 'USDG', network: 'Robinhood Chain', chainId: 4663, vault: 'new' as const, usd: 1180.12, notes: 2 },
  { symbol: 'USDT', network: 'BNB Chain', chainId: 56, vault: 'new' as const, usd: 23, notes: 1 },
];

const chainHoldings: Chains['holdings'] = [
  { chain: 'solana', network: 'Solana', symbol: 'USDC', units: 214_500_000n, decimals: 6, usd: 214.5 },
  { chain: 'starknet', network: 'Starknet', symbol: 'USDC', units: 60_000_000n, decimals: 6, usd: 60 },
];
const LAST = { at: Date.now() - 3 * 3_600_000, nets: { Base: 241_050, 'Robinhood Chain': 118_012, 'BNB Chain': 2_300, Solana: 21_450, Starknet: 6_000 } };
const CHAINS: Record<string, Partial<Chains>> = {
  reading: { unread: ['solana', 'starknet'], settled: false, status: 'reading' },
  failed: { failed: [{ chain: 'solana', counted: false }], holdings: chainHoldings.slice(1) },
  read: { holdings: chainHoldings },
  sent: { holdings: chainHoldings, accounts: [{ chain: 'solana', id: 'solana:preview', address: '7kPsampLeGLoAm1111111111111111111111111111aB', source: 'backup', balances: { usdc: 214_500_000n }, waiting: { usdc: 25_000_000n }, readAt: 1, error: null }] },
};

// The sample claim link (lnk-6) was taken back; any other link is still open.
const sentLink = async (moveId: string) =>
  ({ note: {}, net: { name: 'BNB Chain' }, url: 'https://www.gloam.trade/c#preview', state: moveId === 'lnk-6' ? 'taken' : 'open' }) as unknown as SentLink;

const partwayRun: PaymentRunView = { id: 'e'.repeat(32), recipient: '@yomi', symbol: 'USDC', decimals: 6, network: 'Base', totalWei: '25000000', paidWei: '10000000', count: 3, landed: 1, memosPending: 0, uncertain: false, conflict: false, cancellable: false, stoppable: true, stopped: false };
const listPartway = async () => [partwayRun];

// These screens are photographed: the development-only warning bar would cover the buttons.
LogBox.ignoreAllLogs();

export default function DevHome() {
  const { last, screen, partway, day, lock, hide, net, open, n, chains } = useLocalSearchParams<{ last?: string; chains?: string; open?: string; n?: string; screen?: string; partway?: string; day?: string; lock?: string; hide?: string; net?: string }>();
  const [glass, setGlass] = useState<'shut' | 'lifting' | 'gone'>('shut');
  if (!__DEV__ && process.env.EXPO_PUBLIC_DEV_TOOLS !== '1') return <Redirect href="/" />;
  const Screen = screen === 'history' ? History : screen === 'settings' ? Settings : Home;
  if (screen === 'welcome') {
    return (
      <AuthPreview value={{ live: false, signedIn: false }}>
        <Welcome key={`${open}${n}`} start={(open as Parameters<typeof Welcome>[0]['start']) ?? 'start'} />
      </AuthPreview>
    );
  }
  const none = day === 'empty' || day === 'new' || day === 'moved' || day === 'opening' || day === 'offline';
  const status = day === 'new' || day === 'moved' ? ('nobackup' as const) : day === 'opening' ? ('opening' as const) : day === 'offline' ? ('error' as const) : ('ready' as const);
  const moves = (none ? [] : activity).filter((m) => day === 'arriving' || m.state !== 'arriving').map((m) => ({ ...m, id: m.who === 'Claim link' ? `lnk-${m.id}` : m.id, network: m.network ?? NET[m.coin] }));
  return (
    <SessionPreview key={`${hide}${net}`} value={{ onboarded: true, fresh: false, ...(hide === '1' ? { hidden: true } : {}), ...(net ? { view: net } : {}) }}>
      <AuthPreview value={{ live: true, signedIn: true, address: '0x00000000000000000000000000000000DeadBeef' }}>
        <MoneyPreview value={{ status, moved: day === 'moved', error: day === 'stale' || day === 'offline' ? 'Offline' : null, holdings: none ? [] : day === 'cash' ? holdings.filter((h) => h.symbol !== 'ETH') : holdings, track: none ? [] : sampleTrack, passkeyBackup: day === 'new', moves, receiveTag: 'gloamr3.preview0000mbUf', name: null, depositAddress: '0x00000000000000000000000000000000DeadBeef', readAt: 1, savedAt: 1, refresh: () => {}, sentLink, ...(partway ? { listPayments: listPartway, pots: async () => [] } : {}) }}>
          <ChainsPreview value={CHAINS[chains ?? ''] ?? {}}>
          <ActivityProvider>
            <Stack.Screen options={{ fullScreenGestureEnabled: false }} />
            {Screen === Home ? <ActivityPreview value={last ? { last: LAST } : {}}><Home key={`${open}${n}`} start={(open as Parameters<typeof Home>[0]['start']) ?? null} /></ActivityPreview> : Screen === Settings ? <Settings key={`${open}${n}`} start={(open as Parameters<typeof Settings>[0]['start']) ?? null} /> : <History key={`${open}${n}`} start={open} />}
            <TabBar at={screen === 'history' ? '/history' : screen === 'settings' ? '/settings' : '/'} />
            {lock && glass !== 'gone' ? (
              <GlassCover lift={glass === 'lifting'} label="Gloam is locked" onGone={() => setGlass('gone')}>
                <Button label="Unlock" large onPress={() => setGlass('lifting')} />
              </GlassCover>
            ) : null}
          </ActivityProvider>
          </ChainsPreview>
        </MoneyPreview>
      </AuthPreview>
    </SessionPreview>
  );
}
