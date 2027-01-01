/**
 * Development and test builds only: the real-money flows (send, cash out, swap,
 * @name, proof of funds, claim a link) rendered against a stand-in money layer with sample pots
 * and made-up answers, so how they look can be checked on a simulator without an
 * account. Nothing here reaches a chain or the relay.
 */
import { Redirect, Stack, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { LogBox, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { parseUnits } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

import { Button } from '@/components/Button';
import { Waiting } from '@/components/Loaders';
import { NotConfirmed } from '@/components/NotConfirmed';
import { TabBar } from '@/components/TabBar';
import { Tray } from '@/components/Tray';
import { T } from '@/components/T';
import { AddFlow } from '@/flows/AddFlow';
import { ChainAddFlow } from '@/flows/ChainAddFlow';
import { ChainReceiveFlow } from '@/flows/ChainReceiveFlow';
import { ChainsTray } from '@/flows/ChainsTray';
import { OpenChainAccount } from '@/flows/OpenChainAccount';
import { ActivityPreview } from '@/activity';
import { SavedHome } from '@/components/SavedHome';
import type { SavedBalance } from '@/lib/savedBalance';
import { ReceiptTray } from '@/flows/ReceiptTray';
import { WhatShowsTray } from '@/flows/WhatShowsTray';
import { MoveRow } from '@/components/MoveRow';
import type { Move } from '@/data/mock';
import { ChainSendFlow } from '@/flows/ChainSendFlow';
import { SOLANA_RELAY_ID, type requestCrossChainQuote } from '@/money/crossChain';
import { ClaimFlow } from '@/flows/ClaimFlow';
import { ReceiveFlow } from '@/flows/ReceiveFlow';
import { LiveSendFlow } from '@/flows/LiveSendFlow';
import { NameFlow } from '@/flows/NameFlow';
import { ProveFundsFlow } from '@/flows/ProveFundsFlow';
import { EarnRunning, EarnTakingOut } from '@/flows/EarnRunning';
import { InvestPage } from '@/flows/InvestPage';
import { FarBuyPage } from '@/flows/FarBuyPage';
import { LinkReady } from '@/components/LinkReady';
import type { FarBuy } from '@/money/farBuy';
import { FarBuyPreview } from '@/money/FarBuyProvider';
import { PayrollApprove } from '@/flows/PayrollRun';
import { BRING_LOOKS, bringFunds, BringPreview, isBring, type BringLook } from '@/dev/bringPreview';
import { PAYROLL_LOOKS, PayrollPreview, type PayrollLook } from '@/dev/payrollPreview';
import { PriceMoved } from '@/flows/PriceMoved';
import { SwapFlow } from '@/flows/SwapFlow';
import { cashOutLink } from '@/money/cashOutLink';
import { previewEngine } from '@/money/chains';
import { CHAIN_ASSETS } from '@/money/chains/assets';
import { ChainsPreview } from '@/money/chains/ChainsProvider';
import { outCosts } from '@/money/chains/cashOutTo';
import { stellarHistoryMoves } from '@/money/chains/history';
import { recordMove, seenBy, type ChainMoveRecord } from '@/money/chains/moves';
import type { ChainKey } from '@/money/chains/keys';
import type { ChainsRequest, StellarHistoryRow } from '@/money/chains/types';
import { MONEY_NETWORKS } from '@/money/config';
import { BridgeInFlow, type BridgeApi } from '@/flows/BridgeIn';
import { BRIDGE_ADDRESSES_SINCE, bridgeSource, type BridgeQuote } from '@/money/bridgeIn';
import { NOT_IN, NO_ROOM } from '@/money/history';
import type { Trade } from '@/money/portfolio';
import { useMarkets } from '@/money/useMarkets';
import type { TrackPoint } from '@/data/balanceLine';
import { MaybeSent } from '@/money/landing';
import { crossChainDestination } from '@/money/crossChain';
import { LiveBackupTray } from '@/flows/LiveBackupTray';
import { AddPhoneTray } from '@/flows/AddPhoneTray';
import { AuthPreview } from '@/auth/Auth';
import { randomBytes } from '@/money/vault/random';
import { feeCheck } from '@/money/deposit';
import { MoneyPreview } from '@/money/MoneyProvider';
import { chainRequestLink } from '@/money/chains/requests';
import { requestLink, runSummary } from '@/money/payrollApproval';
import { previewFunds, type WalletFunds } from '@/money/walletFunds';
import type { SavedPayee, SentTo } from '@/money/payees';
import { PeopleTray } from '@/flows/PeopleTray';
import { SavePayee } from '@/components/Payees';
import { PeoplePreview } from '@/people';
import type { NamePlan, NameQuote } from '@/money/nameClaim';
import type { Pot } from '@/money/spend';
import type { SwapPlan, SwapQuoteView } from '@/money/swap';
import { SessionPreview, useSession } from '@/session';
import { usePalette } from '@/theme';

// Stand-in accounts with made-up addresses: no keys behind them, nothing reads a chain.
const sample = (chain: 'solana' | 'starknet', address: string, i: number) => ({ chain, id: `${chain}:sample${i}`, address, source: 'code' as const, balances: {}, readAt: 0, error: null });
const SAMPLE_SOL = [sample('solana', '7kPsampLeGLoAm1111111111111111111111111111aB', 1), sample('solana', '4uQsampLeGLoAm2222222222222222222222222222cD', 2)];
const SAMPLE_STARK = [sample('starknet', '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcd', 3)];

type Open = null | 'sol-add' | 'accounts-in' | 'receive-on-sol' | 'receive-new' | 'receive-wait' | 'receive-down' | 'open-one' | 'open-fail' | 'open-hand' | 'accounts' | 'send-any' | 'cashout-any' | 'send-chain' | 'send-loading' | 'send-failed' | 'ask-sol' | 'ask-stark' | 'ask-none' | 'ask-cut' | 'link-ready' | 'buy-far' | 'buy-sol' | 'buy-stark' | 'sell-sol' | 'rcpt-sold' | 'get-sol' | 'get-sol-stark' | 'get-sol-new' | 'get-sol-cash' | 'rcpt-got' | keyof typeof FAR_LOOKS | AddLook | BringLook | 'pay-approve-total' | 'pay-approve' | PayrollLook | 'earn-on' | 'earn-out' | 'price-moved' | 'rcpt-notin' | 'rcpt-held' | 'rcpt-noroom' | 'rcpt-cross' | 'rcpt-crossed' | 'rcpt-cross-old' | 'bridge-wait' | 'bridge-old' | 'add-orders' | 'coin' | 'coin-shut' | 'invest' | 'invest-one' | 'going' | 'going-new' | 'coin-held' | 'buy' | 'buy-none' | 'sell' | 'send' | 'unsure' | 'cashout' | 'swap' | 'swap-short' | 'name' | 'name-short' | 'prove' | 'claim' | 'receive' | 'bridge-arb' | 'bridge-sol' | 'link-request' | 'link-open' | 'link-claim' | 'link-claimed' | 'link-empty' | 'sol-claim' | 'stark-claim' | 'stark-locked' | 'xlm-claim' | 'xlm-locked' | 'xlm-link' | 'backup' | 'backup-nopk' | 'addphone' | 'wait' | 'takeback' | 'rcpt-prove' | 'snapshot' | 'rcpt-secure' | 'xlm-accept' | 'receive-sol' | 'receive-stark' | 'sol-send' | 'sol-cashout' | 'stark-send' | 'stark-cashout' | 'people' | 'save-address' | 'xlm-send' | 'xlm-cashout' | 'receive-xlm' | 'xlm-accounts' | 'xlm-activity' | 'xlm-shows';

/** Add money, on one page of it, with a made-up wallet. */
const ADD_LOOKS = {
  'add-list': { label: 'Add money: every network', step: 'list', network: 'Robinhood Chain' },
  'add-rh': { label: 'Add money: Robinhood Chain, waiting', step: 'wallet', network: 'Robinhood Chain' },
  'add-rh-in': { label: 'Add money: Robinhood Chain, it landed', step: 'wallet', network: 'Robinhood Chain' },
  'add-lands': { label: 'Add money: lands on', step: 'lands', network: 'Robinhood Chain' },
  'add-bnb': { label: 'Add money: BNB Chain, no fee money', step: 'wallet', network: 'BNB Chain' },
  'add-own': { label: 'Add money: your wallet, no fee money', step: 'own', network: 'BNB Chain' },
  'add-sol': { label: 'Add money: Solana, no account', step: 'wallet', network: 'Solana' },
  'add-sol-on': { label: 'Add money: Solana, waiting', step: 'wallet', network: 'Solana' },
  'add-sol-in': { label: 'Add money: Solana, it landed', step: 'wallet', network: 'Solana' },
  'add-stark': { label: 'Add money: Starknet, no account', step: 'wallet', network: 'Starknet' },
  'add-stark-on': { label: 'Add money: Starknet, waiting', step: 'wallet', network: 'Starknet' },
  'add-stark-in': { label: 'Add money: Starknet, it landed', step: 'wallet', network: 'Starknet' },
} as const;
type AddLook = keyof typeof ADD_LOOKS;
const isAdd = (key: Open): key is AddLook => key !== null && key in ADD_LOOKS;

/** What the made-up wallet holds: 25 on the network that asks, and no coin for its fee on BNB Chain. */
const fakeFunds = (key: AddLook) => (net: typeof rh): WalletFunds => {
  const holds = (key === 'add-rh-in' && net.chainId === 4663) || ((key === 'add-bnb' || key === 'add-own') && net.chainId === 56);
  const token = net.stables[0];
  return { holdings: holds ? [{ net, token: { ...token, native: false, resetFirst: false }, balance: parseUnits('25', token.decimals), reserve: 0n }] : [], fee: feeCheck(net, 0n, 50_000_000n) };
};

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hex = (n: number) => Array.from(randomBytes(n), (b) => b.toString(16).padStart(2, '0')).join('');
const rh = MONEY_NETWORKS.find((n) => n.chainId === 4663)!;
const tempo = MONEY_NETWORKS.find((n) => n.chainId === 4217)!;
const usdg = rh.stables[0];
const gloam = rh.priced.find((t) => t.symbol === 'GLOAM')!;
const usdce = tempo.stables[0];

const base = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
const bnb = MONEY_NETWORKS.find((n) => n.chainId === 56)!;

/** A buy on its way from Base, and the ways it can end. */
const FAR: FarBuy = {
  id: `0x${'5e'.repeat(32)}`, address: '0x00000000000000000000000000000000DeadBeef', wallet: '0x4c1D000000000000000000000000000000007e1a', at: Date.now() - 40_000, since: Date.now() - 20_000, stage: 'crossing',
  from: { chainId: 8453, network: 'Base', symbol: 'USDC', asset: '0x', decimals: 6, amount: '50000000' },
  to: { chainId: 4663, network: 'Robinhood Chain', cash: 'USDG', asset: '0x', decimals: 6, coin: 'GLOAM', name: 'Gloam', coinDecimals: 18 },
  agreed: { paid: '49600000', out: '129000000000000000000' },
};
/** The same paid from Starknet, which goes by way of Base. */
const FROM_STARK = {
  from: { chainId: -25, network: 'Starknet', symbol: 'USDC', asset: 'usdc', decimals: 6, amount: '50000000', starknet: { id: 'starknet:0', address: '0x5', burn: '49650000', arrives: '49537309', block: '1' } },
  stop: { chainId: 8453, network: 'Base', symbol: 'USDC', asset: '0x', decimals: 6 },
} satisfies Partial<FarBuy>;
/** SOL being sold: across to Base, and private there. */
const SELLING = {
  sale: true,
  from: { chainId: 792703809, network: 'Solana', symbol: 'SOL', asset: 'sol', decimals: 9, amount: '250000000', solana: { id: 'solana:0', address: 'x' } },
  to: { chainId: 8453, network: 'Base', cash: 'USDC', asset: '0x', decimals: 6, coin: 'SOL', name: 'Solana', coinDecimals: 9 },
  agreed: { paid: '14870000', out: '14870000' },
} satisfies Partial<FarBuy>;
/** SOL being bought: across to the account on Solana, and private there. */
const GETTING = {
  to: { chainId: 792703809, network: 'Solana', cash: 'SOL', asset: 'sol', decimals: 9, coin: 'SOL', name: 'Solana', coinDecimals: 9 },
  into: { id: 'solana:0', address: 'x', had: '0' },
  agreed: { paid: '830000000', out: '830000000' },
} satisfies Partial<FarBuy>;
const FAR_LOOKS = {
  'far-get': GETTING,
  'far-got': GETTING,
  'far-get-open': { ...GETTING, end: { state: 'address', why: 'Your SOL is on Solana, at your own address, and not private yet. Gloam’s Solana relay is paused for a moment.' }, back: true },
  'far-get-stark': { ...FROM_STARK, ...GETTING, stage: 'landed' },
  'far-sell': SELLING,
  'far-sold': SELLING,
  'far-sell-wallet': { ...SELLING, end: { state: 'wallet', why: 'Your USDC is in your Gloam wallet on Base. The fee service is busy.' } },
  'far-sell-back': { ...SELLING, stage: 'returning' },
  'far-way': {},
  'far-slow': { stage: 'landed' },
  'far-cash': { end: { state: 'cash', why: 'Gloam went up more than 3% while your money was on its way, so it wasn’t bought. Your USDG is in your private balance on Robinhood Chain.' } },
  'far-wallet': { end: { state: 'wallet', why: 'Your USDG is in your Gloam wallet on Robinhood Chain. The fee service is busy.' } },
  'far-back': { end: { state: 'back', why: 'The bridge couldn’t take it, so your USDC is in your Gloam wallet on Base. Add it to your private balance from there.' } },
  'far-sol': { from: { chainId: 792703809, network: 'Solana', symbol: 'USDC', asset: 'usdc', decimals: 6, amount: '50000000', solana: { id: 'solana:0', address: 'x' } } },
  'far-stark': FROM_STARK,
  'far-stark-on': { ...FROM_STARK, stage: 'leaving', stop: { ...FROM_STARK.stop!, on: { id: '0x1', address: '0x2', amount: '49887309' } } },
  'far-stark-lost': { ...FROM_STARK, end: { state: 'unsure', why: 'Nobody can say yet whether it left. If it did, your USDC lands in your Gloam wallet on Base. If it didn’t, it’s still in your private balance on Starknet.' } },
  'far-returning': { stage: 'returning', from: { chainId: 792703809, network: 'Solana', symbol: 'USDC', asset: 'usdc', decimals: 6, amount: '50000000', solana: { id: 'solana:0', address: 'x' } } },
  'far-home': { end: { state: 'home', why: 'The bridge couldn’t take it, so your USDC is in your private balance on Solana again.' } },
  'far-address': { end: { state: 'address', why: 'Your USDC is back on Solana, at your own address, and not private yet. Gloam’s Solana relay is paused for a moment.' } },
} satisfies Record<string, Partial<FarBuy>>;

function pot(net: typeof rh, token: typeof usdg, units: string, largest?: string): Pot {
  const total = parseUnits(units, token.decimals);
  return { net, token, stable: net.stables.includes(token), totalWei: total, largestWei: largest ? parseUnits(largest, token.decimals) : total, multiWei: total, waitingWei: 0n };
}

/**
 * A stand-in bridge: an order that fits whatever was asked, an address nobody
 * should pay (it is shown on a dev screen), and a status that walks from
 * waiting to done over three checks.
 */
function fakeBridge(): BridgeApi {
  let checks = 0;
  return {
    quote: async (a) => {
      await wait(900);
      const amount = a.amount.trim();
      const out = a.coin.stable ? (Number(amount) * 0.9987).toFixed(6) : '61.2';
      const q: BridgeQuote = {
        requestId: `0x${'5e'.repeat(32)}`,
        depositAddress: a.from.kind === 'svm' ? 'DepositXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX' : '0x00000000000000000000000000000000DeadBeef',
        tx: null,
        send: { amount, symbol: a.coin.symbol, chain: a.from.name, chainId: a.from.id, usd: a.coin.stable ? Number(amount) : 61.4 },
        receive: { amount: out, minimum: (Number(out) * 0.995).toFixed(6), symbol: a.land.symbol, chain: a.land.name },
        feeUsd: 0.03,
        appFee: null,
        timeSec: a.from.kind === 'svm' ? 25 : 12,
        bitcoin: false,
      };
      return q;
    },
    status: async () => {
      checks += 1;
      return { stage: checks < 2 ? 'waiting' : checks < 3 ? 'moving' : 'done', outTx: null };
    },
  };
}

const NOW = Date.now();
const DAY_MS = 86_400_000;
const WAITING_ORDER = { requestId: 'a', depositAddress: '0x00000000000000000000000000000000DeadBeef', from: 'Robinhood Chain', symbol: 'USDG', amount: '200', land: 'Base', landChainId: 8453, landToken: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', receiveSymbol: 'USDC', at: Math.max(NOW - 86_000_000, BRIDGE_ADDRESSES_SINCE) };
/** Requests gloam.trade made (scripts/selftest-chain-requests.mts), to addresses nobody holds. */
const ASK_SOL = 'https://www.gloam.trade/app/vault?tab=move&mode=pay#solreq=2GcexcNb8xbJxXrCSaomFCsokQgcEypkVkirDBPPRM5Zmi3FBBVCythTwcCr32kfequiy1ro5t3PCgz1v9fUXcB9qoZVYmbdmZTjUh';
const ASKS = {
  'ask-sol': ASK_SOL,
  'ask-none': ASK_SOL,
  'ask-stark': chainRequestLink({ chain: 'starknet', to: '0x469034c7ab03bd4b2ba0b4b56b6bd9c5e3a6e0fd9e3b3e4d1a1f6c0f3e2d1c0', asset: 'usdc', amount: null }),
  'ask-cut': ASK_SOL.slice(0, -9),
};
const HELD_SOL = { ...SAMPLE_SOL[0]!, balances: { usdc: 48_200_000n, sol: 1_250_000_000n } };
const HELD_STARK = { ...SAMPLE_STARK[0]!, balances: { usdc: 120_500_000n } };
// Stellar, shown here while Gloam isn't open there yet. Made-up addresses, right in shape only.
const XLM_WALLET = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
const xlmTag = (at: string) => `gs1.B${at.repeat(1666).slice(0, 1665)}.${'0123456789ab'}`;
const HELD_XLM = {
  chain: 'stellar' as const,
  id: 'stellar:sample',
  address: xlmTag('Kq7x-Zp2'),
  source: 'backup' as const,
  balances: { usdc: 842_500_000n },
  incoming: [{ id: '1', amount: 250_000_000n }],
  readAt: Date.now(),
  error: null,
};
const XLM_PAYEE = xlmTag('r4Vn_Lw9');
const XLM_ASK = 'https://www.gloam.trade/app/vault?tab=move&mode=pay#xlmreq=';
const XLM_HISTORY = [
  { key: 'a', label: 'Received', ledger: 9, amount: '250000000', status: 'open', payment: '1', party: null, people: null, at: Date.now() - 4 * 60_000, exact: true, tx: 'a1'.repeat(32) },
  { key: 'b', label: 'Received', ledger: 8, amount: '100000000', status: 'taken back', payment: null, party: null, people: null, at: Date.now() - 3 * 3_600_000, exact: true, tx: 'b2'.repeat(32) },
  { key: 'c', label: 'Cashed out', ledger: 7, amount: '497500000', status: null, payment: null, party: XLM_WALLET, people: null, at: Date.now() - 26 * 3_600_000, exact: true, tx: 'c3'.repeat(32) },
  { key: 'd', label: 'Sent', ledger: 6, amount: '1200000000', status: null, payment: null, party: null, people: 5, at: Date.now() - 50 * 3_600_000, exact: true, tx: 'd4'.repeat(32) },
  { key: 'e', label: 'Shielded', ledger: 5, amount: '2500000000', status: null, payment: null, party: XLM_WALLET, people: null, at: Date.now() - 74 * 3_600_000, exact: true, tx: 'e5'.repeat(32) },
] satisfies StellarHistoryRow[];

// Made-up addresses: one saved on each network, and a few used before.
const SAVED: SavedPayee[] = [
  { kind: 'solana', to: '9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin', name: 'Exchange', at: 1 },
  { kind: 'starknet', to: `0x${'5a'.repeat(31)}01`.replace('0x5a', '0x00'), name: 'Ready wallet', at: 1 },
  { kind: 'evm', to: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', name: 'Ledger', at: 1 },
  { kind: 'stellar', to: XLM_WALLET, name: 'Lobstr', at: 1 },
  { kind: 'stellar-private', to: XLM_PAYEE, name: 'Yomi', at: 1 },
];
const SENT: SentTo[] = [
  ...[3, 2, 1].map((at) => ({ kind: 'solana' as const, to: '7Np41oeYqPefeNQEHSv1UDhYrehxin3NStELsSKCT4K2', at })),
  { kind: 'solana-private', to: '6dNUUu7eEwUf3mXFhC1CrFVrjQY2pCqVjEEoTbQj7hJd', at: 4 },
  ...[5, 6].map((at) => ({ kind: 'starknet' as const, to: `0x04${'c3'.repeat(31)}`, at })),
  { kind: 'starknet-private', to: `0x02${'d9'.repeat(31)}`, at: 7 },
  { kind: 'evm', to: '0xdAC17F958D2ee523a2206206994597C13D831ec7', at: 8 },
];
const PRICES = { 8453: { fastBps: 12, deliver: '55121' }, 1: { fastBps: 12, deliver: '868036' }, 42161: { fastBps: 12, deliver: '66846' }, 10: { fastBps: 12, deliver: '50588' }, 137: { fastBps: 12, deliver: '56746' } };

/**
 * A stand-in for the chains engine: made-up fees and answers in the engine's
 * shapes. A cash out to an address ending in f00d loses its answer after the
 * send; one ending in dead is refused. Arrivals show on the third look.
 */
function fakeChainsEngine() {
  let looks = 0;
  const lost = "Gloam's relay didn't answer. It may still go through, so check the balance before sending again.";
  return async (req: ChainsRequest): Promise<unknown> => {
    const end = 'to' in req ? req.to.toLowerCase() : '';
    const move = async (r: unknown) => {
      await wait(2500);
      if (end.endsWith('f00d')) throw new Error(lost);
      if (end.endsWith('dead')) throw new Error('The transfer fee just went up. Nothing was sent. Check the new amounts and slide again.');
      return r;
    };
    switch (req.op) {
      case 'starknet.relay':
        return wait(500).then(() => ({ on: true, funded: true, fees: { usdc: '250000' } }));
      case 'stellar.relay':
        return wait(500).then(() => ({ on: true, funded: true, cashOutFeeBps: 50 }));
      case 'stellar.destination':
        return wait(600).then(() => ({ problem: end.startsWith('ga5z') ? "That Stellar account hasn't added USDC, so it can't be paid." : null }));
      case 'stellar.request':
        return wait(300).then(() => ({ url: `${XLM_ASK}${'4kVq'.repeat(420)}`, qr: `${XLM_ASK}${'8264190375'.repeat(298)}` }));
      case 'stellar.readRequest':
        return wait(300).then(() => ({ to: XLM_PAYEE, amount: '250000000', note: 'Design work', name: 'Yomi' }));
      case 'stellar.pay':
        return move({ txHash: 'f6'.repeat(32), explorer: 'https://stellar.expert/' });
      case 'stellar.cashOut': {
        const fee = (BigInt(req.amount) * BigInt(req.feeBps)) / 10_000n;
        return move({ txHash: 'f7'.repeat(32), explorer: 'https://stellar.expert/', fee: fee.toString(), out: (BigInt(req.amount) - fee).toString() });
      }
      case 'stellar.linkStart':
        return wait(200).then(() => ({ url: XLM_LINK, address: 'xlm-link-0a1b2c3d4e5f', amount: req.amount }));
      case 'stellar.linkGo':
        return move({ state: 'landed', txHash: 'f8'.repeat(32), explorer: 'https://stellar.expert/' });
      case 'stellar.readLink':
        return wait(1400).then(() => (req.link === XLM_LOCKED ? { locked: true, asset: 'usdc', amount: '125000000' } : { locked: false, asset: 'usdc', amount: '125000000', holds: '125000000', used: false }));
      case 'stellar.unlockLink':
        return wait(2500).then(() => {
          if (req.phrase.trim().toLowerCase() !== 'blue harbor') throw new Error('Wrong phrase. Check it with the person who sent the link.');
          return { link: XLM_LINK };
        });
      case 'stellar.claimLink':
        return wait(2500).then(() => ({ state: 'claimed', moved: [{ txHash: 'f9'.repeat(32), amount: '125000000', explorer: 'https://stellar.expert/' }] }));
      case 'starknet.outFees':
        return wait(400).then(() => ({ on: true, burnFee: '250000', prices: PRICES }));
      case 'starknet.payee':
        return wait(600).then(() => ({ state: 'ready' }));
      case 'starknet.cashOutTo': {
        const c = outCosts(BigInt(req.amount), { fastBps: 12, deliver: BigInt(PRICES[req.chainId as 1].deliver) }, 250_000n, 250_000n)!;
        looks = 0;
        return move({ txHash: '0xabc', explorer: 'https://voyager.online/', fee: (c.circle + c.gloam).toString(), arrives: c.arrives.toString() });
      }
      case 'starknet.delivery':
        looks += 1;
        return { state: looks < 3 ? 'waiting' : 'arrived' };
      // Claim links with a made-up account behind them: 12.5 USDC waits in each.
      case 'solana.readLink':
        return wait(1400).then(() => ({ locked: false, asset: 'usdc', amount: '12500000', unspent: { usdc: '12500000' }, notes: 1 }));
      case 'starknet.readLink':
        return wait(1400).then(() => (req.link === LOCKED_LINK ? { locked: true, asset: 'usdc', amount: '12500000' } : { locked: false, asset: 'usdc', amount: '12500000', balance: '12750000', open: true, address: '0x1' }));
      case 'starknet.unlockLink':
        return wait(2500).then(() => {
          if (req.phrase.trim().toLowerCase() !== 'blue harbor') throw new Error('Wrong phrase. Check it with the person who sent the link.');
          return { link: STARK_LINK };
        });
      case 'solana.claimLink':
        return wait(2500).then(() => ({ state: 'claimed', from: 'x', moved: [{ signature: '5x', asset: 'usdc', amount: '12500000', explorer: 'https://solscan.io/' }] }));
      case 'starknet.claimLink':
        return wait(2500).then(() => ({ state: 'claimed', txHash: '0xabc', amount: '12500000', fee: '250000', explorer: 'https://voyager.online/' }));
      case 'starknet.pay':
      case 'starknet.cashOut':
        return move({ txHash: '0xabc', explorer: 'https://voyager.online/', fee: '250000' });
      case 'solana.pay':
        return move({ signature: '5x', blockhash: 'b', state: 'landed', explorer: 'https://solscan.io/', snapshot: null });
      case 'solana.cashOut': {
        const fee = (BigInt(req.amount) * 50n) / 10_000n;
        return move({ signature: '5x', blockhash: 'b', state: 'landed', explorer: 'https://solscan.io/', snapshot: null, out: (BigInt(req.amount) - fee).toString(), fee: fee.toString() });
      }
      default:
        throw new Error(`The preview has no answer for ${req.op}.`);
    }
  };
}

/** A price to another network from Solana, made up: three cents less arrives. */
const quoteStandIn: typeof requestCrossChainQuote = async (q) => {
  await wait(900);
  const d = crossChainDestination(q.destination)!;
  const arrives = (cents: bigint) => ((q.amount - cents * 10_000n) * 10n ** BigInt(d.token.decimals - 6)).toString();
  const at = Date.now();
  return {
    requestId: `0x${'a1'.repeat(32)}`, depositAddress: 'GaHzNbQFLBGTPjKUQfxHjKeVH8fRgQrxF5UEnHfULxY5', sourceChainId: SOLANA_RELAY_ID, sourceChain: 'Solana', asset: q.asset, sourceSymbol: 'USDC', amountIn: q.amount.toString(), sendUsd: null,
    destination: { id: d.id, chainId: d.chainId, chain: d.chain, symbol: d.token.symbol, logo: '', decimals: d.token.decimals }, recipient: q.recipient, refundTo: q.refundTo,
    receive: { amount: '', minimum: '', amountRaw: arrives(3n), minimumRaw: arrives(13n) }, feeUsd: 0.03, timeSec: 12, deadline: Math.floor(at / 1000) + 86_400, at,
  };
};

const ANY_SEND: Open[] = ['send-any', 'cashout-any', 'send-chain'];
const CHAIN_FLOWS: Open[] = ['sol-send', 'sol-cashout', 'stark-send', 'stark-cashout', 'xlm-send', 'xlm-cashout'];
const XLM_SHEETS: Open[] = ['receive-xlm', 'xlm-accounts', 'xlm-activity', 'xlm-shows', 'xlm-link', 'xlm-accept'];
const XLM_MADE: ChainMoveRecord = { v: 1, chain: 'stellar', tx: 'f8'.repeat(32), kind: 'link', asset: 'usdc', amount: '125000000', got: '125000000', fee: '0', to: 'xlm-link-0a1b2c3d4e5f', at: Date.now() - 3_600_000, explorer: 'https://stellar.expert/', usd: null, link: 'https://www.gloam.trade/c#xlm=6nfHFeJAzyVVw44NRhVgWN29MkU19F8uwy7ubesKPSE6ySY' };
const ALL_CHAINS: readonly ChainKey[] = ['solana', 'starknet', 'stellar'];
// The links scripts/selftest-claim-links reads: made from a fixed secret, never paid.
const SOL_LINK = 'https://www.gloam.trade/c#sol=tJC1g98ZH95SsJymHt7MgjDEKd4p6e1WYxLCnca9J';
const STARK_LINK = 'https://www.gloam.trade/c#sn=3etRTpXAiosDYhqyj15NMscVvExd2Z9MhknTY6ogxq';
const LOCKED_LINK = 'https://www.gloam.trade/c#sn=AKFVf3yc5iK56ZeAmxujkFnG6LVqGaCFj4BjZNTtaLgyEgNia2D1TN2qeN28jozwKkupKAdt4uvpT6Cn';
const XLM_LINK = 'https://www.gloam.trade/c#xlm=6nfHFeJAzyVVw44NRhVgWN29MkU19F8uwy7ubesKPSE6ySY';
const XLM_LOCKED = 'https://www.gloam.trade/c#xlm=XUbx1WjQUe2re4oG4cKSGBkcYH9hdJddQuNLu2NsYwUEUKhyYXUe8u5ByNmNBBKfMUF8zbY12nhBGqTS7q9Uv';
const CHAIN_CLAIMS: Partial<Record<NonNullable<Open>, string>> = { 'sol-claim': SOL_LINK, 'stark-claim': STARK_LINK, 'stark-locked': LOCKED_LINK, 'xlm-claim': XLM_LINK, 'xlm-locked': XLM_LOCKED };

/** A real-shaped Gloam address for a key nobody holds: the flows accept it, and nothing sent to it could ever be received. */
const PREVIEW_PAYEE = 'gloamr1.MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEVK8X_q8gUeHruq-BssKWsonXc47smgbnZKsTlx2xhcCxuUooUwd4hsGoGdgRG04r257IBKToZNKS-AGJIYZuhg';

/** The stand-in account's own wallet: no key behind it. */
const STAND_IN = '0x4c1D000000000000000000000000000000007e1a';

/** The stand-in: sample pots, a quote that follows the amount, a plan that checks out. */
function fakeMoney(gloamUnits: string) {
  const pots = [pot(rh, usdg, '250', '180'), pot(rh, gloam, gloamUnits), pot(tempo, usdce, '40')];
  return {
    depositAddress: STAND_IN,
    receiveTag: 'gloamr1.MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEpreview7x5Ag',
    makeRequest: async () => (await wait(900), 'https://www.gloam.trade/r#preview8Kd93LmQ2x'),
    pots: async () => (await wait(400), pots),
    swapCoins: async (chainId: number) => (chainId === 4663 ? [usdg, gloam] : chainId === 4217 ? [...tempo.stables] : chainId === 8453 ? [...MONEY_NETWORKS.find((n) => n.chainId === 8453)!.stables, MONEY_NETWORKS.find((n) => n.chainId === 8453)!.priced[0]!] : []),
    quoteSwap: async (q: { from: string; to: string; amountWei: bigint }) => {
      await wait(700);
      if (q.amountWei > parseUnits('150', 6) && q.from === 'USDG') {
        return { quote: null, stop: { code: 'refund_wont_fit', message: "The vault's limit is too low for this swap's refund note. Swap a smaller amount.", maxIn: parseUnits('150', 6).toString() } };
      }
      const out = q.to === 'GLOAM' ? (q.amountWei * 2_611_858n * 10n ** 12n) / 1_000_000n : q.from === 'GLOAM' ? (q.amountWei * 1_000_000n) / (2_650_000n * 10n ** 12n) : (q.amountWei * 994n) / 1000n;
      const quote: SwapQuoteView = { id: 'preview', amountOut: out, feeBps: 50, impactBps: 30, pegBps: null, warnings: [], routerVersion: 2, quotedAt: Date.now() };
      return { quote, stop: null };
    },
    quoteFar: async (q: { amountWei: bigint; sale?: true; into?: unknown }) => {
      await wait(700);
      if (q.into) return { quote: { id: 'preview', amountOut: (q.amountWei * 1_000_000n) / 59_500n, feeBps: 0, impactBps: null, pegBps: null, warnings: [], routerVersion: 3, quotedAt: Date.now() }, stop: null };
      if (q.sale) return { quote: { id: 'preview', amountOut: (q.amountWei * 59_400n) / 1_000_000n, feeBps: 0, impactBps: null, pegBps: null, warnings: [], routerVersion: 3, quotedAt: Date.now() }, stop: null };
      const quote: SwapQuoteView = { id: 'preview', amountOut: (q.amountWei * 2_585_000n * 10n ** 12n) / 1_000_000n, feeBps: 50, impactBps: 30, pegBps: null, warnings: [], routerVersion: 3, quotedAt: Date.now() };
      return { quote, stop: null };
    },
    planFar: async (q: { amountWei: bigint; starknet?: unknown; sale?: true; into?: unknown }) => {
      await wait(2600);
      const cut = { bps: 15, usd: 0.02 };
      if (q.into) {
        const lands = (q.amountWei * 1_000_000n) / 59_420n;
        return { ask: q, home: { cash: { decimals: 9 } }, fee: { receives: q.amountWei, bps: 50 }, moving: 0.05, cut, lands, quote: { amountOut: lands, feeBps: 0 }, at: Date.now(), dryRun: { ok: true, detail: null }, ...(q.starknet ? { starknet: { costs: { gloam: 350_000n } }, stop: { network: 'Base' } } : {}) } as never;
      }
      if (q.sale) {
        const lands = (q.amountWei * 59_480n) / 1_000_000n;
        return { ask: q, home: { cash: base.stables[0] }, fee: { receives: 0n, bps: 50 }, moving: 0.03, cut, lands, quote: { amountOut: lands, feeBps: 0 }, at: Date.now(), dryRun: { ok: true, detail: null } } as never;
      }
      if (q.starknet) {
        const arrives = q.amountWei - 462_691n;
        return { ask: q, at: Date.now(), cut, home: { cash: usdg }, fee: { receives: arrives, bps: 50 }, moving: 0.26, starknet: { costs: { gloam: 350_000n } }, stop: { network: 'Base' }, lands: (arrives * 995n) / 1000n - 150_000n, quote: { amountOut: (arrives * 2_570_000n * 10n ** 12n) / 1_000_000n, feeBps: 50 }, dryRun: { ok: true, detail: null } } as never;
      }
      const receives = (q.amountWei * 995n) / 1000n;
      const lands = (receives * 9965n) / 10_000n;
      return { ask: q, at: Date.now(), cut, home: { cash: usdg }, fee: { receives, bps: 50 }, moving: Number(receives - lands) / 1e6, lands, quote: { amountOut: (q.amountWei * 2_585_000n * 10n ** 12n) / 1_000_000n, feeBps: 50 }, dryRun: { ok: true, detail: null } } as never;
    },
    planSwap: async (q: { chainId: number; from: string; to: string; amountWei: bigint; quote: SwapQuoteView }) => {
      await wait(1600);
      const net = MONEY_NETWORKS.find((n) => n.chainId === q.chainId)!;
      const tokens = [...net.stables, ...net.priced];
      return {
        net,
        from: tokens.find((t) => t.symbol === q.from)!,
        to: tokens.find((t) => t.symbol === q.to)!,
        amountWei: q.amountWei,
        quote: q.quote,
        mode: q.amountWei === parseUnits('180', 6) ? 'whole' : 'split',
        swap: null,
        split: null,
        dryRun: { ok: true, detail: null },
      } as unknown as SwapPlan;
    },
    quoteName: async (name: string, years: number): Promise<NameQuote> => {
      await wait(500);
      if (name === 'duke') throw new Error('@duke is taken.');
      const price = parseUnits(String(5 * years), 18);
      return { name, years, price, feeBps: 50, noteWei: price + price / 199n };
    },
    planName: async (quote: NameQuote) => {
      await wait(1500);
      return { net: rh, gloam, quote, mode: 'whole', dryRun: { ok: true, detail: null } } as unknown as NamePlan;
    },
    provePayment: async (_id: string, q: { verifier: string }) => (await wait(2500), { text: 'gloampay1:preview', url: 'https://www.gloam.trade/verify#proof=preview', verifier: q.verifier }),
    autoReceive: false,
    setAutoReceive: () => {},
    proveFunds: async (q: { verifier: string }) => {
      await wait(1200);
      return { text: 'gloamfunds1:preview', url: 'https://www.gloam.trade/verify#proof=gloamfunds1:preview', verifier: q.verifier.trim(), notes: 2 };
    },
    // About as long as a real post-quantum proof, so the early seal and the locked slider show.
    planSend: async (q: { to: string; amountWei: bigint; chainId: number }) => {
      await wait(3500);
      const to = q.to.trim();
      // More than the largest USDG balance (180): it goes in three parts, as the real plan would.
      if (q.chainId === rh.chainId && q.amountWei > parseUnits('180', 6)) {
        return { net: rh, token: usdg, amountWei: q.amountWei, runId: 'a'.repeat(32), parts: [1, 2, 3], payee: { label: to.startsWith('@') ? to : `${to.slice(0, 10)}…${to.slice(-4)}` }, dryRun: { ok: true, detail: null } };
      }
      return { payee: { label: to.startsWith('@') ? to : `${to.slice(0, 10)}…${to.slice(-4)}` }, dryRun: { ok: true, detail: null } };
    },
    planLink: async () => {
      await wait(3500);
      return { payee: { label: 'a claim link' }, link: { url: 'https://www.gloam.trade/c#preview' }, dryRun: { ok: true, detail: null } };
    },
    // To another chain: a made-up Relay price, 99.4% of what reaches Relay arriving, 99% at least.
    planCashOut: async (q: { to: string; amountWei: bigint; land?: string }) => {
      await wait(1400);
      const fee = (q.amountWei * 50n) / 10_000n;
      const plan = { to: q.to.trim(), fee: { fee, receives: q.amountWei - fee, bps: 50 }, dryRun: { ok: true, detail: null } };
      const dest = crossChainDestination(q.land);
      if (!dest) return plan;
      const scale = 10n ** BigInt(dest.token.decimals - 6);
      const net = (q.amountWei - fee) * scale;
      const crossChain = {
        requestId: `0x${'c0'.repeat(32)}`,
        depositAddress: '0x4c1D000000000000000000000000000000007e1a',
        destination: { id: dest.id, chainId: dest.chainId, chain: dest.chain, symbol: dest.token.symbol, decimals: dest.token.decimals },
        recipient: q.to.trim(),
        refundTo: '0x8E7400000000000000000000000000000000a1b2',
        receive: { amountRaw: ((net * 994n) / 1000n).toString(), minimumRaw: ((net * 990n) / 1000n).toString() },
        feeUsd: 0.04,
      };
      return { ...plan, to: crossChain.depositAddress, crossChain };
    },
    // As if 100 USDG was added two days ago and 40 USDC.e twenty minutes ago, both from this stand-in wallet.
    cashOutLink: (q: { chainId: number; symbol: string; amountWei: bigint; to: string }) => {
      const now = Date.now();
      const note = (net: typeof rh, token: typeof usdg, units: string, at: number) => ({ id: `${at}-0xabcdef12`, chainId: net.chainId, asset: token.address, amountWei: parseUnits(units, token.decimals).toString(), createdAt: at, from: STAND_IN, source: 'local' as const });
      const net = q.chainId === tempo.chainId ? tempo : rh;
      const token = [...net.stables, ...net.priced].find((t) => t.symbol === q.symbol)!;
      return cashOutLink({ notes: [note(rh, usdg, '100', now - 2 * 86_400_000), note(tempo, usdce, '40', now - 20 * 60_000)], chainId: net.chainId, asset: token.address, decimals: token.decimals, stable: net.stables.includes(token), amountWei: q.amountWei, to: q.to, owner: STAND_IN });
    },
    // A result like the real ones: no saved payment waiting on its memos.
    send: async (plan: { parts?: number[] }, progress?: (landed: number, count: number) => void) => {
      for (const n of plan.parts ?? []) {
        await wait(2500);
        progress?.(n, 3);
      }
      await wait(plan.parts ? 300 : 1500);
      return {};
    },
    cashOut: async () => {
      await wait(1500);
      return { hash: '0x', id: 'out-1' };
    },
    // Any gloam.trade/r# link reads as 25 USDG asked for; ending it in "open" leaves the amount to the payer.
    readRequest: async (text: string) => {
      await wait(700);
      if (!text.includes('/r#')) throw new Error('Preview: try gloam.trade/r#preview8Kd93LmQ2x.');
      return { to: PREVIEW_PAYEE, net: rh, token: usdg, amountWei: text.endsWith('open') ? null : parseUnits('25', 6), note: 'Dinner on Friday' };
    },
    // Any gloam.trade/c# link reads as a 25 USDG claim; ending it in "claimed", "empty" or "unread" shows those states.
    openClaim: async (text: string) => {
      await wait(500);
      if (!text.includes('/c#')) throw new Error('Preview: try gloam.trade/c#abc, or end it in claimed, empty or unread.');
      return { net: rh, token: usdg, amountWei: parseUnits('25', 6), note: 'Lunch on me', received: { id: text.trim() }, onPhone: true };
    },
    claimState: async (link: { received: { id: string } }) => {
      await wait(1400);
      const end = link.received.id;
      return end.endsWith('claimed') ? 'claimed' : end.endsWith('empty') ? 'empty' : end.endsWith('unread') ? 'unknown' : 'ready';
    },
    planClaim: async () => {
      await wait(3500);
      return { net: rh, dryRun: { ok: true, detail: null } };
    },
    claim: async () => wait(1500),
    // A claim link this phone sent that nobody has used yet, to take back.
    sentLink: async () => (await wait(300), { note: {}, net: rh, url: 'https://www.gloam.trade/c#previewTakeBack', state: 'open' }),
    planTakeBack: async () => {
      await wait(3500);
      return { net: rh, dryRun: { ok: true, detail: null } };
    },
  };
}

// Photographed, like dev-home: the development-only warning bar would cover the buttons.
LogBox.ignoreAllLogs();

export default function DevFlows() {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState<Open>(null);
  // gloam://dev-flows?open=xlm-send goes straight to one.
  const { open: asked } = useLocalSearchParams<{ open?: string }>();
  const { prefs } = useSession();
  const show = (key: Open) => {
    // Set before the sheet mounts: it asks for prices at once.
    previewEngine(isBring(key) || ANY_SEND.includes(key) || CHAIN_FLOWS.includes(key) || XLM_SHEETS.includes(key) || (key && CHAIN_CLAIMS[key]) ? fakeChainsEngine() : null);
    previewFunds(isAdd(key) ? fakeFunds(key) : isBring(key) ? bringFunds : null);
    setOpen(key);
  };
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- a dev link opens a sheet once
    if (asked) show(asked as Open);
  }, [asked]);
  const short = open === 'name-short' || open === 'swap-short';
  // One stand-in per case: the flows' effects key on these functions.
  const money = useMemo(() => fakeMoney(short ? '2' : '1200'), [short]);
  const claimLink = open ? CHAIN_CLAIMS[open] : undefined;
  const chainFlow = open && CHAIN_FLOWS.includes(open) ? open : null;
  useEffect(
    () => () => {
      previewEngine(null);
      previewFunds(null);
    },
    [],
  );
  if (!__DEV__ && process.env.EXPO_PUBLIC_DEV_TOOLS !== '1') return <Redirect href="/" />;
  const close = () => setOpen(null);
  const rows: { key: Open; label: string }[] = [
    { key: 'send', label: 'Send' },
    { key: 'cashout', label: 'Cash out' },
    { key: 'send-any', label: 'Send, with Solana and Starknet money' },
    { key: 'ask-sol', label: 'A request on Solana, opened' },
    { key: 'ask-stark', label: 'A request on Starknet, no amount' },
    { key: 'ask-none', label: 'A request on Solana, nothing there' },
    { key: 'ask-cut', label: 'A request cut short' },
    { key: 'cashout-any', label: 'Cash out, with Solana and Starknet money' },
    { key: 'send-chain', label: 'Send, only Solana and Starknet money' },
    { key: 'send-loading', label: 'Send, nothing yet and Solana loading' },
    { key: 'send-failed', label: 'Send, nothing and Solana didn’t load' },
    { key: 'people', label: 'People' },
    { key: 'save-address', label: 'Save an address' },
    { key: 'unsure', label: 'Not confirmed yet' },
    { key: 'swap', label: 'Swap' },
    { key: 'name', label: 'Get your @name' },
    { key: 'name-short', label: '@name, not enough GLOAM' },
    { key: 'prove', label: 'Prove your balance' },
    { key: 'claim', label: 'Claim a link' },
    { key: 'receive', label: 'Receive and request' },
    { key: 'bridge-arb', label: 'Bring over from Arbitrum' },
    { key: 'bridge-sol', label: 'Bring over from Solana' },
    { key: 'link-request', label: 'Opened from a request link' },
    { key: 'link-open', label: 'Request link, no amount' },
    { key: 'link-claim', label: 'Opened from a claim link' },
    { key: 'link-claimed', label: 'Claim link, already claimed' },
    { key: 'link-empty', label: 'Claim link, nothing in it' },
    { key: 'takeback', label: 'Take back a link' },
    { key: 'rcpt-prove', label: 'Receipt: prove a payment' },
    { key: 'snapshot', label: 'Read-only view of a web wallet' },
    { key: 'rcpt-secure', label: 'Receipt: not secured yet' },
    { key: 'rcpt-notin', label: 'Receipt: a deposit the vault never showed' },
    { key: 'rcpt-held', label: 'Receipt: a buy that didn’t go through' },
    { key: 'rcpt-noroom', label: 'Receipt: the same, no room in the vault' },
    { key: 'rcpt-cross', label: 'Receipt: cash out to another network' },
    { key: 'rcpt-crossed', label: 'Receipt: cash out that arrived' },
    { key: 'rcpt-cross-old', label: 'Receipt: cash out from before orders were kept' },
    { key: 'bridge-wait', label: 'Bring over: nothing has arrived' },
    { key: 'bridge-old', label: 'Bring over: an address no longer used' },
    { key: 'add-orders', label: 'Add money: orders on the list' },
    { key: 'xlm-accept', label: 'Receipt: accept a payment' },
    { key: 'backup', label: 'Back up, with a passkey' },
    { key: 'backup-nopk', label: 'Back up, no passkey on this phone' },
    { key: 'addphone', label: 'Add this phone' },
    { key: 'wait', label: 'A long wait' },
    ...(Object.keys(ADD_LOOKS) as AddLook[]).map((key) => ({ key, label: ADD_LOOKS[key].label })),
    ...BRING_LOOKS,
    { key: 'pay-approve', label: 'Approve a payday, each payment shown' },
    { key: 'pay-approve-total', label: 'Approve a payday, the total only' },
    ...PAYROLL_LOOKS,
    { key: 'earn-on', label: 'Design: earning' },
    { key: 'earn-out', label: 'Design: taking money out' },
    { key: 'price-moved', label: 'Design: the price moved' },
    { key: 'coin', label: 'Invest: a coin’s own page' },
    { key: 'coin-shut', label: 'Invest: one that can’t be bought here' },
    { key: 'buy', label: 'Invest: buy a coin' },
    { key: 'invest', label: 'Invest: three coins, one bought here' },
    { key: 'invest-one', label: 'Invest: one coin that came in another way' },
    { key: 'going', label: 'Invest: how it’s going' },
    { key: 'going-new', label: 'Invest: how it’s going, nothing bought yet' },
    { key: 'coin-held', label: 'Invest: a coin you bought' },
    { key: 'buy-none', label: 'Invest: buy with no cash there' },
    { key: 'sell', label: 'Invest: sell a coin' },
    { key: 'receive-on-sol', label: 'Receive, on Solana' },
    { key: 'receive-new', label: 'Receive on Starknet, no account' },
    { key: 'receive-wait', label: 'Receive on Solana, still opening' },
    { key: 'receive-down', label: 'Receive on Solana, no answer' },
    { key: 'open-one', label: 'Open an account, the backup keeps its code' },
    { key: 'open-fail', label: 'Open an account, the backup fails' },
    { key: 'open-hand', label: 'Open an account, a code to save' },
    { key: 'accounts', label: 'Accounts, one in the backup' },
    { key: 'accounts-in', label: 'Accounts, money to make private' },
    { key: 'sol-add', label: 'Make it private on Solana' },
    { key: 'receive-sol', label: 'Receive on Solana, two accounts' },
    { key: 'receive-stark', label: 'Receive on Starknet' },
    // Only a development build takes the stand-in engine (money/chains previewEngine).
    ...(__DEV__
      ? ([
          { key: 'stark-cashout', label: 'Cash out from Starknet' },
          { key: 'stark-send', label: 'Send on Starknet' },
          { key: 'sol-cashout', label: 'Cash out from Solana' },
          { key: 'sol-send', label: 'Send on Solana' },
          { key: 'xlm-cashout', label: 'Cash out from Stellar' },
          { key: 'xlm-send', label: 'Send on Stellar' },
          { key: 'receive-xlm', label: 'Receive on Stellar' },
          { key: 'xlm-accounts', label: 'Accounts, Stellar open' },
          { key: 'xlm-activity', label: 'Activity on Stellar' },
          { key: 'xlm-shows', label: 'What Stellar shows' },
          { key: 'sol-claim', label: 'Solana claim link' },
          { key: 'stark-claim', label: 'Starknet claim link' },
          { key: 'stark-locked', label: 'Starknet claim link, locked' },
          { key: 'xlm-claim', label: 'Stellar claim link' },
          { key: 'xlm-locked', label: 'Stellar claim link, locked' },
          { key: 'xlm-link', label: 'Receipt of a Stellar claim link' },
        ] as { key: Open; label: string }[])
      : []),
  ];
  return (
    // Sample money only, so the slide works without the phone's own Face ID prompt.
    <SessionPreview value={{ onboarded: true, prefs: { ...prefs, faceId: false } }}>
    <MoneyPreview value={money as never}>
      {/* Pushed over Home, so on iOS 26 a sideways drag anywhere would pop it, the slide to confirm included. Edge swipe only. */}
      <Stack.Screen options={{ fullScreenGestureEnabled: false }} />
      <ScrollView style={{ flex: 1, backgroundColor: p.bg }} contentContainerStyle={{ padding: 20, paddingTop: insets.top + 20, gap: 12 }}>
        <T size={20} weight="bold">
          Flow check
        </T>
        <T size={14} tone="soft">
          The real-money flows with sample balances and made-up answers. Nothing here reaches a chain.
        </T>
        <View style={{ gap: 10, marginTop: 6 }}>
          {rows.map((r) => (
            <Button
              key={r.key}
              label={r.label}
              kind="secondary"
              onPress={() => show(r.key)}
            />
          ))}
        </View>
      </ScrollView>
      {open === 'people' || open === 'save-address' ? (
        <ChainsPreview value={{ sent: SENT }}>
          <PeoplePreview list={SAVED}>
            {open === 'people' ? (
              <PeopleTray onClose={close} />
            ) : (
              <Tray title="Done" stepKey="save-address" onClose={close}>
                <SavePayee kind="evm" to="0xdAC17F958D2ee523a2206206994597C13D831ec7" />
              </Tray>
            )}
          </PeoplePreview>
        </ChainsPreview>
      ) : null}
      {open === 'send-any' || open === 'cashout-any' || open === 'send-chain' || open === 'send-loading' || open === 'send-failed' ? (
        <ChainsPreview
          value={
            open === 'send-loading'
              ? { unread: ['solana'], settled: false }
              : open === 'send-failed'
                ? { failed: [{ chain: 'solana', counted: false }] }
                : { accounts: [HELD_SOL, HELD_STARK], act: (_id, run) => run(), remember: async () => {}, edit: async () => {}, sent: SENT }
          }>
          <PeoplePreview list={SAVED}>
            <MoneyPreview key={open} value={{ ...(money as object), ...(open === 'send-any' || open === 'cashout-any' ? {} : { pots: async () => [] }) } as never}>
              <LiveSendFlow key={open} mode={open === 'cashout-any' ? 'cashout' : 'send'} onClose={close} />
            </MoneyPreview>
          </PeoplePreview>
        </ChainsPreview>
      ) : null}
      {open === 'ask-sol' || open === 'ask-stark' || open === 'ask-none' || open === 'ask-cut' ? (
        <ChainsPreview value={{ accounts: open === 'ask-none' ? [HELD_STARK] : [HELD_SOL, HELD_STARK], settled: true, act: (_id, run) => run(), remember: async () => {}, edit: async () => {}, sent: SENT }}>
          <PeoplePreview list={SAVED}>
            <LiveSendFlow key={open} mode="send" start={ASKS[open]} onAdd={close} onClose={close} />
          </PeoplePreview>
        </ChainsPreview>
      ) : null}
      {open === 'send' || open === 'cashout' ? (
        <ChainsPreview value={{ sent: SENT }}>
          <PeoplePreview list={SAVED}>
            <LiveSendFlow mode={open} onClose={close} />
          </PeoplePreview>
        </ChainsPreview>
      ) : null}
      {open === 'unsure' ? <NotConfirmed text={new MaybeSent().message} onClose={close} /> : null}
      {open === 'swap' || open === 'swap-short' ? <SwapFlow onClose={close} /> : null}
      {open === 'name' || open === 'name-short' ? <NameFlow onClose={close} onSwap={() => setOpen('swap')} /> : null}
      {open === 'prove' ? <ProveFundsFlow onClose={close} /> : null}
      {open === 'claim' ? <ClaimFlow onClose={close} /> : null}
      {open === 'receive' || open === 'receive-on-sol' || open === 'receive-new' || open === 'receive-wait' || open === 'receive-down' ? (
        <ChainsPreview
          value={{
            status: 'ready',
            accounts: open === 'receive' || open === 'receive-on-sol' ? [HELD_SOL] : [],
            unread: open === 'receive-wait' ? ['solana'] : [],
            failed: open === 'receive-down' ? [{ chain: 'solana', counted: false }] : [],
            settled: open !== 'receive-wait',
            backs: ['solana', 'starknet'],
            openNew: async () => void (await wait(3000)),
            act: (_id, run) => run(),
          }}>
          <ReceiveFlow key={open} start={open === 'receive' ? undefined : open === 'receive-new' ? 'Starknet' : 'Solana'} onClose={close} onAdd={close} onClaim={close} onAddPhone={close} />
        </ChainsPreview>
      ) : null}
      {open === 'link-request' || open === 'link-open' ? (
        <LiveSendFlow key={open} mode="send" start={`https://www.gloam.trade/r#preview8Kd93LmQ2x${open === 'link-open' ? 'open' : ''}`} onClose={close} />
      ) : null}
      {open === 'link-claim' || open === 'link-claimed' || open === 'link-empty' ? <ClaimFlow key={open} start={`https://www.gloam.trade/c#previewLunch4Q${open.slice('link-'.length)}`} onClose={close} /> : null}
      {claimLink ? (
        <ChainsPreview value={{ accounts: [HELD_SOL, HELD_STARK, HELD_XLM], act: (_id, run) => run(), remember: async () => {}, edit: async () => {} }}>
          <ClaimFlow key={open} start={claimLink} onClose={close} />
        </ChainsPreview>
      ) : null}
      {open === 'backup' || open === 'backup-nopk' ? (
        <MoneyPreview
          key={open}
          value={{ ...(money as object), status: 'nobackup', passkeyBackup: open === 'backup', backUpWithPasskey: () => wait(1500), backUpWithSignature: () => wait(1500) } as never}>
          <LiveBackupTray onClose={close} />
        </MoneyPreview>
      ) : null}
      {open === 'addphone' ? (
        // A stand-in wallet: the code and link are real, and nothing ever arrives for them.
        <AuthPreview value={{ live: true, signedIn: true, address: '0x00000000000000000000000000000000DeadBeef', signMessage: async () => ({ r: hex(32), s: hex(32) }) }}>
          <AddPhoneTray onClose={close} />
        </AuthPreview>
      ) : null}
      {open === 'open-one' || open === 'open-fail' || open === 'open-hand' ? (
        <ChainsPreview
          value={{
            backs: open === 'open-hand' ? [] : ['solana', 'starknet'],
            openNew: async () => {
              await wait(4000);
              if (open === 'open-fail') throw new Error('The backup service answered 503');
            },
            addCode: async () => {
              await wait(1500);
              return HELD_SOL.address;
            },
          }}>
          <OpenChainAccount key={open} onClose={close} onAddPhone={close} onOpened={close} />
        </ChainsPreview>
      ) : null}
      {open === 'accounts' ? (
        <ChainsPreview value={{ accounts: [{ ...HELD_SOL, source: 'backup' }, { ...HELD_STARK, source: 'code' }], act: (_id, run) => run() }}>
          <ChainsTray onClose={close} />
        </ChainsPreview>
      ) : null}
      {open === 'receive-sol' || open === 'receive-stark' ? <ChainReceiveFlow key={open} accounts={open === 'receive-sol' ? SAMPLE_SOL : SAMPLE_STARK} onClose={close} /> : null}
      {chainFlow ? (
        <ChainsPreview value={{ act: (_id, run) => run(), remember: async () => {}, edit: async () => {}, sent: SENT }}>
          <PeoplePreview list={SAVED}>
            <ChainSendFlow key={chainFlow} account={chainFlow.startsWith('sol') ? HELD_SOL : chainFlow.startsWith('xlm') ? HELD_XLM : HELD_STARK} mode={chainFlow.endsWith('send') ? 'send' : 'cashout'} onClose={close} quote={quoteStandIn} />
          </PeoplePreview>
        </ChainsPreview>
      ) : null}
      {open && XLM_SHEETS.includes(open) ? (
        <ChainsPreview value={{ open: ALL_CHAINS, accounts: [HELD_SOL, HELD_STARK, HELD_XLM], act: (_id, run) => run(), accept: async () => void (await wait(2500)) }}>
          {open === 'receive-xlm' ? <ChainReceiveFlow accounts={[HELD_XLM]} onClose={close} /> : null}
          {open === 'xlm-accounts' ? <ChainsTray onClose={close} /> : null}
          {open === 'xlm-shows' ? <WhatShowsTray start="stellar" onClose={close} /> : null}
          {open === 'xlm-activity' ? <StellarActivity onClose={close} /> : null}
          {open === 'xlm-accept' ? (
            <ReceiptTray
              move={{ id: 'acct-stellar-in', kind: 'in', who: 'Private payment', at: Date.parse('2026-12-26T18:20:00Z'), usd: 12.5, coin: 'USDC', network: 'Stellar', state: 'arriving', eta: 'Accept it to keep it', account: { fee: null, got: null, explorer: null, sees: 'Whoever paid you can take it back until you accept it.', accept: { account: HELD_XLM.id, payment: 'p1' } } }}
              sealed={false}
              onClose={close}
            />
          ) : null}
          {open === 'xlm-link' ? <ReceiptTray move={recordMove(XLM_MADE, undefined, HELD_XLM.id)} sealed={false} onClose={close} /> : null}
        </ChainsPreview>
      ) : null}
      {open === 'rcpt-prove' || open === 'rcpt-secure' ? (
        <ReceiptTray
          key={open}
          move={{ id: 'imp-preview', kind: 'in', who: 'Private payment', at: Date.parse('2026-12-26T18:20:00Z'), usd: 25, coin: 'USDC', network: 'Base', ...(open === 'rcpt-secure' ? { state: 'arriving' as const, eta: 'Not secured yet' } : {}) }}
          sealed={false}
          onClose={close}
        />
      ) : null}
      {open === 'snapshot' ? <SnapshotSample onClose={close} /> : null}
      {open === 'takeback' ? (
        <ReceiptTray move={{ id: 'pay-preview', kind: 'out', who: 'Claim link', at: Date.parse('2026-12-26T18:20:00Z'), usd: 25, coin: 'USDC', symbol: 'USDG', network: 'Robinhood Chain', note: 'Lunch on me' }} sealed={false} onClose={close} />
      ) : null}
      {/* Pages for what isn't open yet. Made-up people and numbers, and nothing behind the buttons. */}
      {open === 'pay-approve' || open === 'pay-approve-total' ? <ApproveSample key={open} each={open === 'pay-approve'} onClose={close} /> : null}
      {PAYROLL_LOOKS.some((l) => l.key === open) ? <PayrollPreview key={open} look={open as PayrollLook} onClose={close} /> : null}
      {open === 'earn-on' ? <EarnRunning value={1557.9} made={31.18} rate="3.6" onTakeOut={() => setOpen('earn-out')} onAdd={() => {}} onClose={close} /> : null}
      {open === 'earn-out' ? <EarnTakingOut total={1500} back={600} onClose={close} /> : null}
      {open === 'invest' || open === 'invest-one' || open === 'going' || open === 'going-new' || open === 'coin-held' ? <InvestSample key={open} look={open} onClose={() => setOpen(null)} /> : null}
      {open === 'coin' || open === 'coin-shut' || open === 'buy' || open === 'buy-none' || open === 'sell' ? (
        <InvestPage key={open} coin={open === 'coin-shut' ? 'ZEC' : open === 'buy-none' ? 'ETH' : 'GLOAM'} side={open === 'buy' || open === 'buy-none' ? 'buy' : open === 'sell' ? 'sell' : undefined} sealed={false} onSeal={() => {}} onSend={() => {}} onAdd={close} onClose={() => setOpen(null)} />
      ) : null}
      {open === 'price-moved' ? (
        <MovedSample onClose={close} />
      ) : null}
      {open === 'wait' ? (
        <Tray title="" stepKey="wait" onClose={close} locked>
          <Waiting label="Opening your wallet" note="Only you can use it, not even Gloam" slowAfter={4000} slowNote="Taking a while. Closing this won't stop it." action={{ label: 'Close', onPress: close }} />
        </Tray>
      ) : null}
      {isAdd(open) ? (
        <ChainsPreview
          value={{
            accounts:
              open === 'add-stark-on' || open === 'add-stark-in'
                ? [{ ...SAMPLE_STARK[0], waiting: open === 'add-stark-in' ? { [CHAIN_ASSETS.starknet[0].id]: 25_000_000n } : {} }]
                : open === 'add-sol-on' || open === 'add-sol-in'
                  ? [{ ...HELD_SOL, waiting: open === 'add-sol-in' ? { usdc: 25_000_000n } : {} }]
                  : [],
            act: () => wait(2500).then(() => Promise.reject(new Error('This is a preview, so nothing moved.'))),
            addCode: async () => (await wait(1500), SAMPLE_STARK[0].address),
          }}>
          <AddFlow key={open} start={ADD_LOOKS[open]} onAddPhone={close} onClose={close} />
        </ChainsPreview>
      ) : null}
      {open === 'sol-add' ? (
        <ChainsPreview value={{ act: async <T,>() => (await wait(2500), { state: 'landed', amount: '25000000', explorer: 'https://solscan.io/', signature: '', blockhash: '', snapshot: null } as T) }}>
          <ChainAddFlow account={{ ...HELD_SOL, waiting: { usdc: 25_000_000n, sol: 420_000_000n } }} onClose={close} />
        </ChainsPreview>
      ) : null}
      {open === 'accounts-in' ? (
        <ChainsPreview value={{ accounts: [{ ...HELD_SOL, source: 'backup', waiting: { usdc: 25_000_000n, sol: 420_000_000n } }, { ...HELD_STARK, source: 'code' }], act: (_id, run) => run() }}>
          <ChainsTray onClose={close} />
        </ChainsPreview>
      ) : null}
      {open === 'link-ready' ? <LinkReady amount="$60" coins="60 USDC" symbol="USDC" network="Base" link="https://www.gloam.trade/c#preview" onClose={close} /> : null}
      {open === 'buy-far' || open === 'buy-sol' || open === 'buy-stark' ? (
        <ChainsPreview value={{ accounts: [{ ...HELD_SOL, balances: { usdc: 48_200_000n, usdt: 12_000_000n, sol: 1_250_000_000n } }, HELD_STARK].slice(open === 'buy-stark' ? 1 : 0), act: (_id, run) => run() }}>
        <FarBuyPreview key={open} value={{ list: [open === 'buy-sol' ? { ...FAR, ...FAR_LOOKS['far-sol'] } : open === 'buy-stark' ? { ...FAR, ...FROM_STARK } : FAR], start: async () => (await wait(1800), FAR.id) }}>
          <MoneyPreview value={{ ...(money as object), pots: async () => (await wait(300), open !== 'buy-far' ? [] : [pot(base, base.stables[0], '182.4'), pot(bnb, bnb.stables[0], '64.1'), pot(tempo, usdce, '40')]) } as never}>
            <InvestPage coin="GLOAM" side="buy" sealed={false} onSeal={() => {}} onSend={() => {}} onAdd={close} onClose={() => setOpen(null)} />
          </MoneyPreview>
        </FarBuyPreview>
        </ChainsPreview>
      ) : null}
      {open === 'sell-sol' ? (
        <ChainsPreview value={{ accounts: [HELD_SOL], holdings: [{ chain: 'solana', network: 'Solana', symbol: 'SOL', units: 1_250_000_000n, decimals: 9, usd: 74.6 }], act: (_id, run) => run() }}>
          <FarBuyPreview value={{ list: [{ ...FAR, ...SELLING }], start: async () => (await wait(1800), FAR.id) }}>
            <MoneyPreview value={{ ...(money as object), status: 'ready', holdings: [], pots: async () => (await wait(300), []) } as never}>
              <InvestPage coin="SOL" sealed={false} onSeal={() => {}} onSend={() => {}} onAdd={close} onClose={() => setOpen(null)} />
            </MoneyPreview>
          </FarBuyPreview>
        </ChainsPreview>
      ) : null}
      {open === 'get-sol' || open === 'get-sol-stark' || open === 'get-sol-new' || open === 'get-sol-cash' ? (
        <ChainsPreview key={open} value={{ accounts: open === 'get-sol-new' ? [] : open === 'get-sol' ? [HELD_SOL] : open === 'get-sol-stark' ? [HELD_SOL, HELD_STARK] : [{ ...HELD_SOL, balances: { usdc: 48_200_000n } }], backs: ['solana'], act: (_id, run) => run() }}>
          <FarBuyPreview value={{ list: [{ ...FAR, ...GETTING }], start: async () => (await wait(1800), FAR.id) }}>
            <MoneyPreview value={{ ...(money as object), pots: async () => (await wait(300), open === 'get-sol' || open === 'get-sol-new' ? [pot(base, base.stables[0], '182.4'), pot(bnb, bnb.stables[0], '64.1')] : []) } as never}>
              <InvestPage coin="SOL" side="buy" sealed={false} onSeal={() => {}} onSend={() => {}} onAdd={close} onClose={() => setOpen(null)} />
            </MoneyPreview>
          </FarBuyPreview>
        </ChainsPreview>
      ) : null}
      {open === 'rcpt-got' ? <ReceiptTray move={{ id: 'got-preview', kind: 'swap', who: 'Bought SOL', at: Date.parse('2026-12-29T17:20:00Z'), usd: 50, coin: 'USDC', symbol: 'SOL', network: 'Solana', units: 0.83, gave: { symbol: 'USDC', amount: '50', network: 'Base', units: 50 }, across: true, account: { fee: '0.5%, plus the bridge’s', got: null, explorer: 'https://solscan.io/', sees: seenBy({ chain: 'solana', kind: 'add' }) } }} sealed={false} onClose={close} /> : null}
      {open === 'rcpt-sold' ? <ReceiptTray move={{ id: 'sold-preview', kind: 'swap', who: 'Sold SOL', at: Date.parse('2026-12-29T15:20:00Z'), usd: 14.87, coin: 'USDC', symbol: 'USDC', network: 'Base', gave: { symbol: 'SOL', amount: '0.25', network: 'Solana', units: 0.25 }, across: true }} sealed={false} onClose={close} /> : null}
      {open !== null && open in FAR_LOOKS ? (
        <FarBuyPreview key={open} value={{ list: [{ ...FAR, ...FAR_LOOKS[open as keyof typeof FAR_LOOKS] }], ended: open === 'far-sold' ? { [FAR.id]: { r: { ...FAR, ...SELLING }, end: { state: 'sold', got: 14_870_000n } } } : open === 'far-got' ? { [FAR.id]: { r: { ...FAR, ...GETTING }, end: { state: 'bought', got: 830_000_000n } } } : {}, stuck: open === 'far-slow' ? { [FAR.id]: 'This is taking longer than usual. It carries on by itself.' } : {} }}>
          <FarBuyPage id={FAR.id} onClose={close} />
        </FarBuyPreview>
      ) : null}
      {isBring(open) ? <BringPreview key={open} look={open} account={SAMPLE_STARK[0]!} onClose={close} /> : null}
      {open === 'rcpt-notin' ? (
        <MoneyPreview value={{ letGoOfAdd: () => wait(1200).then(() => 'gone' as const) }}>
          <ReceiptTray move={{ id: '1766870000000-0xabc', kind: 'add', who: 'From Robinhood Chain', at: NOW - 86_000_000, usd: 200, coin: 'USDG', symbol: 'USDG', network: 'Robinhood Chain', state: 'arriving', eta: NOT_IN }} sealed={false} onClose={close} />
        </MoneyPreview>
      ) : null}
      {open === 'rcpt-held' || open === 'rcpt-noroom' ? (
        <MoneyPreview key={open} value={{ depositAddress: '0x00000000000000000000000000000000DeadBeef', bringBack: () => wait(1200).then(() => (open === 'rcpt-held' ? ('back' as const) : ('no-room' as const))), takeOut: () => wait(1500).then(() => ({ hash: '0x' as const, amount: '24.87', symbol: 'USDC' })) }}>
          <ReceiptTray move={{ id: 'swr-1766870000000', kind: 'swap', who: 'Swap refund', at: NOW - 6_000_000, usd: 24.85, coin: 'USDC', symbol: 'USDC', network: 'Base', state: 'arriving', eta: open === 'rcpt-held' ? 'Held for you' : NO_ROOM }} sealed={false} onClose={close} />
        </MoneyPreview>
      ) : null}
      {open === 'rcpt-cross' || open === 'rcpt-crossed' || open === 'rcpt-cross-old' ? (
        <MoneyPreview key={open} value={{}}>
          <ReceiptTray
            move={{
              id: 'out-1', kind: 'cashout', who: 'To 0x7a3f…c21e on Base', to: '0x7a3f00000000000000000000000000000000c21e', at: NOW - 40_000, usd: 1200, coin: 'USDG', symbol: 'USDG', network: 'Robinhood Chain',
              crossing: open === 'rcpt-cross-old' ? { chain: 'Base' } : { chain: 'Base', order: 'a', address: 'b', symbol: 'USDC', got: '1193640000', decimals: 6, ...(open === 'rcpt-crossed' ? { end: 'done' as const, tx: `0x${'ab'.repeat(32)}` } : {}) },
            }}
            sealed={false}
            onClose={close}
          />
        </MoneyPreview>
      ) : null}
      {open === 'bridge-wait' || open === 'bridge-old' ? (
        <BridgeInFlow api={{ ...fakeBridge(), status: async () => ({ stage: 'waiting', outTx: null }) }} from={bridgeSource('Robinhood Chain')!} resume={open === 'bridge-old' ? { ...WAITING_ORDER, at: 1 } : WAITING_ORDER} onClose={close} onBack={close} onAddPrivately={close} />
      ) : null}
      {open === 'add-orders' ? (
        <AddFlow start={{ step: 'choose', network: 'Base', orders: [{ order: WAITING_ORDER, stage: 'waiting' }, { order: { ...WAITING_ORDER, requestId: 'b', from: 'Solana', symbol: 'USDC', amount: '50' }, stage: 'moving' }, { order: { ...WAITING_ORDER, requestId: 'c', from: 'Tron', symbol: 'USDT', amount: '1,200' }, stage: 'done' }] }} onAddPhone={close} onClose={close} />
      ) : null}
      {open === 'bridge-arb' || open === 'bridge-sol' ? (
        <BridgeInFlow key={open} api={fakeBridge()} from={bridgeSource(open === 'bridge-arb' ? 'Arbitrum' : 'Solana')!} onClose={close} onBack={close} onAddPrivately={close} />
      ) : null}
      <TabBar at="/" />
    </MoneyPreview>
    </SessionPreview>
  );
}

/** A web wallet looked at from here: a made-up backup, kept only while this is open. */
function SnapshotSample({ onClose }: { onClose: () => void }) {
  const owner = '0x00000000000000000000000000000000DeadBeef';
  const [saved, save] = useState<SavedBalance | undefined>(undefined);
  const lines = [
    { network: 'Base', symbol: 'USDC', quantity: '120.5', usd: 120.5 },
    { network: 'Robinhood Chain', symbol: 'USDG', quantity: '25', usd: 25 },
    { network: 'Elysium', symbol: 'HYPE', quantity: '0.4', usd: null },
  ];
  return (
    <AuthPreview value={{ live: true, signedIn: true, address: owner, createView: (() => wait(60_000)) as never, readBalance: async () => (await wait(1500), { owner, savedAt: Date.parse('2026-12-26T18:20:00Z'), partial: false, lines }) }}>
      <ActivityPreview value={{ saved, save }}>
        <SavedHome onClose={onClose} />
      </ActivityPreview>
    </AuthPreview>
  );
}

/** Coins held, some bought here: made-up amounts at today's real prices. */
function InvestSample({ look, onClose }: { look: 'invest' | 'invest-one' | 'going' | 'going-new' | 'coin-held'; onClose: () => void }) {
  const markets = useMarkets();
  const priceOf = (s: string) => markets?.find((m) => m.symbol === s)?.usd ?? 0;
  const one = look === 'invest-one' || look === 'going-new';
  const track: TrackPoint[] = [
    { at: NOW - 60 * DAY_MS, units: 0.3, symbol: 'ETH', network: 'Base' },
    ...(one ? [] : [{ at: NOW - 12 * DAY_MS, units: 0.1, symbol: 'ETH', network: 'Base' }, { at: NOW - 3 * DAY_MS, units: 0.05, symbol: 'ETH', network: 'Base' }, { at: NOW - 5 * DAY_MS, units: 900, symbol: 'GLOAM', network: 'Robinhood Chain' }, { at: NOW - 2 * DAY_MS, units: -300, symbol: 'GLOAM', network: 'Robinhood Chain' }]),
  ].map((p) => ({ ...p, usd: p.units * priceOf(p.symbol) }));
  const had = (s: string) => track.reduce((t, p) => (p.symbol === s ? t + p.units! : t), 0);
  const holding = (symbol: string, network: string, units: number) => ({ symbol, network, units, usd: units * priceOf(symbol), vault: 'new' as const });
  const trades: Trade[] = one ? [] : [
    { at: NOW - 12 * DAY_MS, symbol: 'ETH', network: 'Base', units: 0.1, usd: 180 },
    { at: NOW - 5 * DAY_MS, symbol: 'GLOAM', network: 'Robinhood Chain', units: 900, usd: 250 },
    { at: NOW - 3 * DAY_MS, symbol: 'ETH', network: 'Base', units: 0.05, usd: 78 },
    { at: NOW - 2 * DAY_MS, symbol: 'GLOAM', network: 'Robinhood Chain', units: -300, usd: 101 },
  ];
  if (!markets?.length) return null;
  return (
    <MoneyPreview value={{ status: 'ready', holdings: [holding('ETH', 'Base', had('ETH')), ...(one ? [] : [holding('GLOAM', 'Robinhood Chain', had('GLOAM')), holding('HYPE', 'Elysium', 0.4)])] as never, track, trades, swapCoins: async (chainId: number) => (chainId === 4663 ? [usdg, gloam] : chainId === 8453 ? [base.stables[0], base.priced[0]!] : []) as never }}>
      <InvestPage going={look === 'going' || look === 'going-new'} coin={look === 'coin-held' ? 'ETH' : undefined} sealed={false} onSeal={() => {}} onSend={() => {}} onAdd={onClose} onClose={onClose} />
    </MoneyPreview>
  );
}

/** A coin's page with the sheet over it, both on today's price. */
function MovedSample({ onClose }: { onClose: () => void }) {
  const eth = useMarkets()?.find((m) => m.symbol === 'ETH');
  return (
    <>
      <InvestPage coin="ETH" sealed={false} onSeal={() => {}} onSend={() => {}} onClose={onClose} />
      {eth ? <PriceMoved coin="Ethereum" saw={`${(200 / eth.usd).toPrecision(4)} ETH`} now={`${((200 / eth.usd) * 0.994).toPrecision(4)} ETH`} onAccept={onClose} onClose={onClose} /> : null}
    </>
  );
}

/** A payday someone else drew up. The key is a well-known test one, so the answer really is signed and can be read back. */
function ApproveSample({ each, onClose }: { each: boolean; onClose: () => void }) {
  const [{ link, signer }] = useState(() => {
    const base = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
    const rows = [
      { name: 'Yomi', kind: 'gloam' as const, payName: 'yomi', recipient: 'gloamr3.sample', amount: '1400000000', note: 'December' },
      { name: 'Robin', kind: 'gloam' as const, payName: 'robin', recipient: 'gloamr3.sample', amount: '1800000000' },
      { name: 'Kris', kind: 'link' as const, recipient: '', amount: '900000000' },
      { name: 'Romeo', kind: 'gloam' as const, recipient: 'gloamr3.sample', amount: '1100000000' },
    ];
    const salt = `0x${'5a'.repeat(32)}` as const;
    const run = runSummary({ id: '1'.repeat(32), title: 'Payday, 27 December 2026', employer: STAND_IN, chainId: base.chainId, pool: base.pool, asset: base.stables[0].address, rows }, salt);
    return { link: requestLink({ v: 1, run, ...(each ? { lines: rows, salt } : {}) }), signer: privateKeyToAccount(`0x${'11'.repeat(32)}`) };
  });
  const signMessage = async (message: string) => {
    const s = await signer.signMessage({ message });
    await wait(900);
    return { r: s.slice(2, 66), s: s.slice(66, 130) };
  };
  return (
    <AuthPreview value={{ live: true, signedIn: true, address: signer.address, signMessage }}>
      <PayrollApprove link={link} onClose={onClose} />
    </AuthPreview>
  );
}

/** The rows a Stellar account's history makes, and the receipt each opens. */
function StellarActivity({ onClose }: { onClose: () => void }) {
  const [move, setMove] = useState<Move | null>(null);
  if (move) return <ReceiptTray move={move} sealed={false} onClose={() => setMove(null)} />;
  return (
    <Tray title="Activity" stepKey="xlm-activity" onClose={onClose}>
      <View style={{ paddingTop: 6 }}>
        {stellarHistoryMoves(HELD_XLM.id, XLM_HISTORY, []).map((m) => (
          <MoveRow key={m.id} move={m} sealed={false} onPress={() => setMove(m)} />
        ))}
      </View>
    </Tray>
  );
}
