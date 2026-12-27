/**
 * What the Gloam wallet holds on one network, and whether it can pay that network's own
 * fee, read again every few seconds while a screen waits for money to land there.
 * Public reads of a public wallet: nothing about the private balance is asked.
 */
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import type { Address } from 'viem';

import { MONEY_LIVE } from '@/data/flags';

import { MONEY_NETWORKS, type MoneyNetwork } from './config';
import { readFeeCheck, readWalletHoldings, type FeeCheck, type WalletHolding } from './deposit';
import { useMoney } from './MoneyProvider';

export type WalletFunds = { holdings: WalletHolding[]; fee: FeeCheck | null };

let standIn: ((net: MoneyNetwork) => WalletFunds) | null = null;
/** Development only: made-up wallets for the flow check. */
export function previewFunds(answer: ((net: MoneyNetwork) => WalletFunds) | null) {
  if (__DEV__) standIn = answer;
}

export async function readFunds(net: MoneyNetwork, wallet: string): Promise<WalletFunds> {
  if (__DEV__ && standIn) return standIn(net);
  const [holdings, fee] = await Promise.all([readWalletHoldings(wallet as Address, [net]), readFeeCheck(net, wallet as Address)]);
  return { holdings, fee };
}

/** Everything the wallet holds, on every network. */
export async function readAllHoldings(wallet: string): Promise<WalletHolding[]> {
  if (__DEV__ && standIn) {
    const answer = standIn;
    return MONEY_NETWORKS.flatMap((net) => answer(net).holdings);
  }
  return readWalletHoldings(wallet as Address);
}

const EVERY_MS = 8_000;

/** `net` null: nothing to watch. The last good read stays when one fails. */
export function useWalletFunds(net: MoneyNetwork | null): WalletFunds | null {
  const wallet = useMoney().depositAddress;
  const [got, setGot] = useState<{ key: string; funds: WalletFunds } | null>(null);
  const key = net && wallet ? `${net.chainId}:${wallet.toLowerCase()}` : null;
  useEffect(() => {
    if (!key || !net || !wallet || !MONEY_LIVE) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const look = async () => {
      if (AppState.currentState === 'active') {
        const funds = await readFunds(net, wallet).catch(() => null);
        if (live && funds) setGot({ key, funds });
      }
      if (live) timer = setTimeout(look, EVERY_MS);
    };
    void look();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
    // the key names the network and the wallet
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return got && got.key === key ? got.funds : null;
}
