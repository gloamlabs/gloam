/**
 * Development only: moving money from the Gloam wallet into Starknet, against a
 * made-up wallet, bridge and account, so each page can be looked at. Nothing
 * here reaches a chain. The slide walks through the stages by itself.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { parseUnits, zeroHash } from 'viem';

import { AddFlow } from '@/flows/AddFlow';
import { BringOnItsWay, BringToStarknet, type BringApi } from '@/flows/BringToStarknet';
import { bringCosts, bringFrom, type BringIn } from '@/money/chains/bringIn';
import { BringInPreview, type BringIns, type Stuck } from '@/money/chains/BringInProvider';
import type { BringEnd } from '@/money/chains/bringInFollow';
import { ChainsPreview, type ChainAccount } from '@/money/chains/ChainsProvider';
import { MONEY_NETWORKS, type MoneyNetwork } from '@/money/config';
import { feeCheck, ownFee } from '@/money/deposit';
import type { WalletFunds } from '@/money/walletFunds';

export const BRING_LOOKS = [
  { key: 'bring-pick', label: 'To Starknet: pick' },
  { key: 'bring-amount', label: 'To Starknet: from Robinhood Chain' },
  { key: 'bring-nogas', label: 'To Starknet: no fee money' },
  { key: 'bring-add', label: 'To Starknet: in Add money' },
  { key: 'bring-own', label: 'To Starknet: from Make it private' },
  { key: 'bring-way', label: 'To Starknet: leaving' },
  { key: 'bring-cross', label: 'To Starknet: crossing' },
  { key: 'bring-stuck', label: 'To Starknet: held up' },
  { key: 'bring-fee', label: 'To Starknet: a higher fee' },
  { key: 'bring-done', label: 'To Starknet: private' },
  { key: 'bring-public', label: 'To Starknet: not private yet' },
  { key: 'bring-back', label: 'To Starknet: came back' },
] as const;
export type BringLook = (typeof BRING_LOOKS)[number]['key'];
export const isBring = (key: string | null): key is BringLook => BRING_LOOKS.some((l) => l.key === key);

const HELD: Record<number, [string, string]> = { 4663: ['USDG', '25'], 8453: ['USDC', '120.5'], 56: ['USDT', '40'] };

/** Made-up holdings: dollars on three networks, and nothing for BNB Chain's own fee. */
export const bringFunds = (net: MoneyNetwork): WalletFunds => {
  const held = HELD[net.chainId];
  const token = held && net.stables.find((t) => t.symbol === held[0]);
  return {
    holdings: token ? [{ net, token: { ...token, native: false, resetFirst: false }, balance: parseUnits(held[1], token.decimals), reserve: 0n }] : [],
    fee: feeCheck(net, net.chainId === 56 ? 0n : 10n ** 16n, 50_000_000n),
  };
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const fakePlan: BringApi = {
  plan: async (q) => {
    await wait(1400);
    const { source, token } = bringFrom(q.net.chainId, q.token.address)!;
    const amount = q.typed / 10n ** BigInt(token.decimals - 6);
    if (amount < 1_000_000n) throw new Error('$1 at least.');
    const order = source.route === 'order';
    const cost = 2_400_000_000_000n;
    return {
      net: q.net,
      source,
      token,
      wallet: q.wallet,
      account: q.account,
      amount,
      pay: q.typed + (order ? parseUnits('0.06', token.decimals) : 0n),
      costs: bringCosts(amount, 1.3, 250_000n, q.addFee)!,
      bridge: order ? 60_000n : 0n,
      fees: { bring: 250_000n, add: q.addFee },
      order: null,
      calls: [],
      simulation: { ok: true, method: 'simulateV1', gasUsed: [], detail: null },
      gas: { coin: feeCheck(q.net, 0n, 1n).coin, cost, missing: q.net.chainId === 56 ? ownFee(q.net, 0n, cost) : null },
      at: 0,
    };
  },
};

const record = (stage: BringIn['stage'], at: number): BringIn => ({
  v: 1,
  id: 'look',
  wallet: `0x${'1'.repeat(40)}`,
  account: 'starknet:sample3',
  to: '0x1',
  chainId: 4663,
  paid: '20.06',
  symbol: 'USDG',
  amount: '20000000',
  fee: '250000',
  addFee: '250000',
  nonce: 1,
  block: null,
  at,
  since: at,
  stage,
  sent: zeroHash,
  burn: zeroHash,
  landed: '19747400',
});

const ENDS: Partial<Record<BringLook, BringEnd>> = {
  'bring-done': { state: 'private', got: 19_497_400n },
  'bring-public': { state: 'public', why: "Gloam's relay is busy. Try again in a moment." },
  'bring-back': { state: 'back', why: "The bridge couldn't take it, so it went back to your Gloam wallet." },
};

const STUCK: Partial<Record<BringLook, Stuck>> = {
  'bring-stuck': { why: 'This is taking longer than usual. It carries on by itself.' },
  'bring-fee': { why: '', fee: 300_000n },
};

export function BringPreview({ look, account, onClose }: { look: BringLook; account: ChainAccount; onClose: () => void }) {
  const [at] = useState(() => Date.now() - 14_000);
  const [walk, setWalk] = useState<{ r: BringIn; end?: BringEnd } | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const still = look !== 'bring-own' && look !== 'bring-pick' && look !== 'bring-amount' && look !== 'bring-nogas';
  const value = useMemo<Partial<BringIns>>(() => {
    const shown = still ? record(look === 'bring-way' ? 'sent' : 'burned', at) : walk?.r;
    const end = still ? ENDS[look] : walk?.end;
    const held = STUCK[look];
    const stuck: Record<string, Stuck> = held ? { look: held } : {};
    return {
      list: shown && !end ? [shown] : [],
      ended: shown && end ? { [shown.id]: { r: shown, end } } : {},
      stuck,
      start: async () => {
        await wait(1800);
        const first = record('sent', Date.now());
        setWalk({ r: first });
        void (async () => {
          for (const stage of ['burned', 'landed'] as const) {
            await wait(3500);
            if (live.current) setWalk({ r: { ...first, stage } });
          }
          await wait(3500);
          if (live.current) setWalk({ r: first, end: ENDS['bring-done'] });
        })();
        return first;
      },
    };
  }, [still, look, at, walk]);
  const net = MONEY_NETWORKS.find((n) => n.chainId === (look === 'bring-nogas' ? 56 : 4663))!;
  const [start] = useState(() => (look === 'bring-pick' ? undefined : { chainId: net.chainId, token: net.stables[0]!.address, typed: '20' }));
  return (
    <ChainsPreview value={{ accounts: [{ ...account, waiting: look === 'bring-public' ? { usdc: 19_747_400n } : {} }], act: (_id, run) => run() }}>
      <BringInPreview value={value}>
        {look === 'bring-own' ? (
          <AddFlow start={{ step: 'own', network: 'Robinhood Chain', bring: fakePlan }} onClose={onClose} />
        ) : look === 'bring-add' ? (
          <AddFlow start={{ step: 'choose', network: 'Starknet', bring: fakePlan }} onClose={onClose} />
        ) : still ? (
          <BringOnItsWay id="look" onClose={onClose} />
        ) : (
          <BringToStarknet account={account} start={start} api={fakePlan} onClose={onClose} onBack={onClose} />
        )}
      </BringInPreview>
    </ChainsPreview>
  );
}
