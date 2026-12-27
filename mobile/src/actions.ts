/**
 * What the + at the foot of the app can start. The menu lives with the base buttons,
 * above every tab; the flows live on Home. A choice made in one is kept here until
 * Home picks it up, the way an opened link is (links/opened).
 */
import { useSyncExternalStore } from 'react';

import { usePhone } from '@/components/PhoneLink';
import { WEB_TOOLS } from '@/data/flags';
import { MONEY_LIVE, PREVIEW_MONEY } from '@/data/mode';
import { chainNamed } from '@/money/chains/assets';
import { useMoney } from '@/money/MoneyProvider';
import { SWAPS_ON_PHONE } from '@/money/swap';
import { useSession } from '@/session';

export type Action = 'send' | 'receive' | 'add' | 'swap' | 'cashout';

export const ACTION_LABEL: Record<Action, string> = {
  send: 'Send',
  receive: 'Receive',
  add: 'Add money',
  swap: 'Swap',
  cashout: 'Cash out',
};

/** What Home can be asked for: anything on the menu, and Payroll from a reminder (notify/usePaydayTap). */
type Asked = Action | 'payroll';
let asked: Asked | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

export function askFor(action: Asked) {
  asked = action;
  tell();
}

/** Hands the choice over once, and forgets it. */
export function takeAsked(): Asked | null {
  const action = asked;
  asked = null;
  if (action) tell();
  return action;
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

export function useAsked(): Asked | null {
  return useSyncExternalStore(subscribe, () => asked, () => asked);
}

/**
 * What can be started right now, farthest from the thumb first. Empty while there is no
 * balance to act on: still opening, not set up, or not read (the same rule Home follows).
 */
export function useActions(): Action[] {
  const money = useMoney();
  const phone = usePhone();
  const { view } = useSession();
  // The read-only views have nothing to start.
  if (PREVIEW_MONEY || (phone?.selected && !MONEY_LIVE)) return [];
  if (MONEY_LIVE && (money.status !== 'ready' || money.error)) return [];
  // On a chain with accounts of its own (Solana, Starknet, Stellar) money comes in through Receive, and swaps run in the vaults only.
  const own = chainNamed(view) !== null;
  const swaps = MONEY_LIVE && WEB_TOOLS && SWAPS_ON_PHONE && !own && Boolean(money.swapCoins) && money.holdings.length > 0;
  return ['cashout', ...(swaps ? (['swap'] as const) : []), ...(own ? [] : (['add'] as const)), 'receive', 'send'];
}
