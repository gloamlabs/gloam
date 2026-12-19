/**
 * Home on sample money, for looking at it in a debug build: the real screen,
 * with a stand-in session, sign-in and balance. Nothing here reaches a chain
 * or reads a backup. Debug builds, or a test build made with
 * EXPO_PUBLIC_DEV_TOOLS=1 (never a store build).
 */
import { Redirect, Stack } from 'expo-router';

import { ActivityProvider } from '@/activity';
import Home from '@/app/index';
import { AuthPreview } from '@/auth/Auth';
import { activity } from '@/data/mock';
import { MoneyPreview } from '@/money/MoneyProvider';
import type { SentLink } from '@/money/spend';
import { SessionPreview } from '@/session';

const NET: Record<string, string> = { USDC: 'Base', USDT: 'BNB Chain', USDG: 'Robinhood Chain' };

const holdings = [
  { symbol: 'USDC', network: 'Base', chainId: 8453, vault: 'new' as const, usd: 2410.5, notes: 3 },
  { symbol: 'USDG', network: 'Robinhood Chain', chainId: 4663, vault: 'new' as const, usd: 1180.12, notes: 2 },
  { symbol: 'USDT', network: 'BNB Chain', chainId: 56, vault: 'new' as const, usd: 23, notes: 1 },
];

// The sample claim link (lnk-6) was taken back; any other link is still open.
const sentLink = async (moveId: string) =>
  ({ note: {}, net: { name: 'BNB Chain' }, url: 'https://www.gloam.trade/c#preview', state: moveId === 'lnk-6' ? 'taken' : 'open' }) as unknown as SentLink;

export default function DevHome() {
  if (!__DEV__ && process.env.EXPO_PUBLIC_DEV_TOOLS !== '1') return <Redirect href="/" />;
  const moves = activity.filter((m) => m.state !== 'arriving').map((m) => ({ ...m, id: m.who === 'Claim link' ? `lnk-${m.id}` : m.id, network: NET[m.coin] }));
  return (
    <SessionPreview value={{ onboarded: true, fresh: false }}>
      <AuthPreview value={{ live: true, signedIn: true, address: '0x00000000000000000000000000000000DeadBeef' }}>
        <MoneyPreview value={{ status: 'ready', holdings, moves, receiveTag: 'gloamr3.preview0000mbUf', name: null, depositAddress: '0x00000000000000000000000000000000DeadBeef', readAt: 1, savedAt: 1, refresh: () => {}, sentLink }}>
          <ActivityProvider>
            <Stack.Screen options={{ fullScreenGestureEnabled: false }} />
            <Home />
          </ActivityProvider>
        </MoneyPreview>
      </AuthPreview>
    </SessionPreview>
  );
}
