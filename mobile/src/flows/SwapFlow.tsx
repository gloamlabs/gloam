/**
 * A private swap with real money on (web Swap tab, lib/vaultSwapRun): one coin in
 * the private balance for another on the same network, through the Gloam relay,
 * so nobody can see who swapped. The coins and amounts are public, like any trade
 * on the exchange it goes through.
 *
 * The quote updates as the amount is typed and is held to the SDK's stops (price
 * impact, the peg between dollar coins, the refund fitting the vault's limit);
 * a stop says what would pass. "Next" proves the swap on this phone and dry-runs
 * the router's call before the review shows anything. A note larger than the
 * amount is split first, and the swap of that piece is proved once it lands.
 * Sending happens only with MONEY_SEND_LIVE on.
 *
 * Invest opens it as a trade: cash into one coin, or that coin back into cash. Cash on a
 * network where the coin doesn't trade buys it too: the money makes the trip first, as part
 * of the same buy (money/farBuy), and FarBuyPage follows it. SOL held on Solana is sold by the
 * same trip, and bought by it into the person's private account there.
 */
import * as Haptics from 'expo-haptics';
import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { formatUnits, parseUnits } from 'viem';

import { Button } from '@/components/Button';
import { AmountPage } from '@/components/AmountPage';
import { AmountSkeleton } from '@/components/AmountSkeleton';
import { EndPage, FlatPage } from '@/components/EndPage';
import { Fact } from '@/components/Facts';
import { OthersSee } from '@/components/OthersSee';
import { CoinOn, Pick, Picks } from '@/components/Picks';
import { Press } from '@/components/Press';
import { ReviewPage } from '@/components/ReviewPage';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { CheckedNotSent, NotConfirmed } from '@/components/NotConfirmed';
import { Tray } from '@/components/Tray';
import { typedOf } from '@/components/Keypad';
import { asCash, exact, ofCoin } from '@/data/amounts';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { FarBuyPage } from '@/flows/FarBuyPage';
import { OpenChainAccount } from '@/flows/OpenChainAccount';
import type { BridgeLand } from '@/money/bridgeIn';
import { CHAIN_ASSETS, SOLANA_ID, STARKNET_ID } from '@/money/chains/assets';
import { useChains, type ChainAccount, type Chains } from '@/money/chains/ChainsProvider';
import { readStarknetCosts } from '@/money/chains/starknetCosts';
import { bridgeable, buysAcross, homeFor, PRICE_ROOM_PERCENT, SALE_LANDS, sellsAcross } from '@/money/farBuy';
import { freshSale, stopFor, type FarPlan, type SolanaCash, type StarknetCash } from '@/money/farBuyPlan';
import { useFarBuys } from '@/money/FarBuyProvider';
import { networkNamed } from '@/data/networks';
import { moneyNetwork, type MoneyToken } from '@/money/config';
import { notConfirmed } from '@/money/landing';
import { UNREAD, useMoney } from '@/money/MoneyProvider';
import type { SwapStop } from '@/money/prover/types';
import { feePercent, type Pot } from '@/money/spend';
import { SwapEnded, type SwapPlan, type SwapQuoteView, type SwapResult } from '@/money/swap';
import { tokenLogo } from '@/money/tokenLogo';
import { lastResort } from '@/money/useTradable';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

type Step = 'amount' | 'from' | 'to' | 'checking' | 'review' | 'swapping' | 'checked' | 'unsure' | 'ended' | 'done';

/** A swap's "from": a pot with money on a network where swaps run, and the coins it can go to there. `land`: cash that crosses to the coin's own network first. */
type From = { pot: Spend; to: MoneyToken[]; land?: BridgeLand; solana?: SolanaCash; starknet?: StarknetCash };
/** What it is paid with: a vault's pot, or the same shape for the cash in a private account on Solana or Starknet. */
type Spend = Pick<Pot, 'stable' | 'totalWei' | 'largestWei'> & { net: Pick<Pot['net'], 'chainId' | 'name' | 'stables'>; token: Pick<MoneyToken, 'symbol' | 'address' | 'decimals'> };

/** The coin as it is where cash crosses to: on a network with a vault, or in a private account on Solana. */
function coinAt(land: BridgeLand, symbol: string): MoneyToken | null {
  if (land.chainId !== SOLANA_ID) return moneyNetwork(land.chainId)?.priced.find((t) => t.symbol === symbol) ?? null;
  const t = CHAIN_ASSETS.solana.find((x) => x.symbol === symbol);
  return t ? { symbol: t.symbol, address: t.id as MoneyToken['address'], decimals: t.decimals } : null;
}
/** Where cash crosses to for a buy: to the coin itself, or to the network it trades on. */
const buyLand = (trade: Trade | undefined): BridgeLand | null => (trade?.side === 'buy' ? (buysAcross(trade.coin) ?? homeFor(trade.on)) : null);

/** The dollars in private accounts on Solana that can cross to `land` and buy `symbol` there, always in the same order. */
function onSolana(accounts: readonly ChainAccount[], land: BridgeLand, symbol: string): From[] {
  const coin = coinAt(land, symbol);
  // The bridge doesn't take cash that is on the coin's own network already.
  if (!coin || land.chainId === SOLANA_ID) return [];
  return accounts
    .filter((a) => a.chain === 'solana' && a.address)
    .flatMap((a) => CHAIN_ASSETS.solana.map((t) => ({ a, t, units: a.balances[t.id] ?? 0n })))
    .filter(({ t, units }) => units > 0n && bridgeable(SOLANA_ID, t.symbol))
    .map(({ a, t, units }) => ({
      pot: { net: { chainId: SOLANA_ID, name: 'Solana', stables: [] }, token: { symbol: t.symbol, address: `${a.id}:${t.id}`, decimals: t.decimals }, stable: true, totalWei: units, largestWei: units } as unknown as Spend,
      to: [coin],
      land,
      solana: { id: a.id, address: a.address, asset: t.id, symbol: t.symbol, decimals: t.decimals },
    }));
}

/** A coin in private accounts on Solana that is sold by moving it across, for the dollars it lands as. */
function soldFromSolana(accounts: readonly ChainAccount[], symbol: string): From[] {
  const cash = moneyNetwork(SALE_LANDS.chainId)?.stables.find((t) => same(t.address, SALE_LANDS.token));
  const t = CHAIN_ASSETS.solana.find((x) => x.symbol === symbol);
  if (!cash || !t || !sellsAcross('Solana', symbol)) return [];
  return accounts
    .map((a) => ({ a, units: a.chain === 'solana' && a.address ? (a.balances[t.id] ?? 0n) : 0n }))
    .filter(({ units }) => units > 0n)
    .map(({ a, units }) => ({
      pot: { net: { chainId: SOLANA_ID, name: 'Solana', stables: [] }, token: { symbol: t.symbol, address: `${a.id}:${t.id}`, decimals: t.decimals }, stable: false, totalWei: units, largestWei: units } as unknown as Spend,
      to: [cash],
      land: SALE_LANDS,
      solana: { id: a.id, address: a.address, asset: t.id, symbol: t.symbol, decimals: t.decimals },
    }));
}

/** The same for the USDC in private accounts on Starknet, which goes by way of Base. */
function onStarknet(accounts: readonly ChainAccount[], land: BridgeLand, symbol: string, act: Chains['act']): From[] {
  const coin = coinAt(land, symbol);
  const usdc = CHAIN_ASSETS.starknet[0]!;
  if (!coin) return [];
  return accounts
    .map((a) => ({ a, units: a.chain === 'starknet' && a.address ? (a.balances[usdc.id] ?? 0n) : 0n }))
    .filter(({ units }) => units > 0n)
    .map(({ a, units }) => ({
      pot: { net: { chainId: STARKNET_ID, name: 'Starknet', stables: [] }, token: { symbol: usdc.symbol, address: `${a.id}:${usdc.id}`, decimals: usdc.decimals }, stable: true, totalWei: units, largestWei: units } as unknown as Spend,
      to: [coin],
      land,
      starknet: { id: a.id, address: a.address, asset: usdc.id, symbol: usdc.symbol, decimals: usdc.decimals, costs: () => readStarknetCosts(a.id, act) },
    }));
}

/** Cash already on the coin's network is used first when there is this much of it: nothing has to cross. */
const ENOUGH_HERE = 10;

/** One coin bought with cash, or sold for it. `on`: the networks where it trades. */
export type Trade = { side: 'buy' | 'sell'; coin: string; name: string; on: string[] };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** One way to pay, whatever its place in the list. */
const keyOfFrom = (x: From) => `${x.pot.net.chainId}:${x.pot.token.address.toLowerCase()}`;
const isCash = (x: Spend, t: MoneyToken) => x.net.stables.some((s) => same(s.address, t.address));
/** "Base", "Base or Tempo", "Base, Tempo or BNB Chain". */
const orList = (names: string[]) => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`);

/** Why it stopped, for someone buying or selling. The kit's own words where they already say it. */
function stopLine(stop: SwapStop, trade: Trade | undefined, network: string, symbol: string): string {
  const it = trade?.side === 'sell' ? 'sale' : 'buy';
  if (stop.code === 'swap_small' && stop.floorUsd) return `On ${network} a ${trade ? it : 'swap'} has to be about $${Math.ceil(stop.floorUsd).toLocaleString('en-US')} or more right now, to cover the network’s fee`;
  if (!trade) return stop.message;
  if (stop.code === 'too_thin' || stop.code === 'impact_unknown') return `Too much ${trade.coin} for ${network} right now. Try a smaller amount`;
  if (stop.code === 'refund_wont_fit' || stop.code === 'over_room') return `The ${network} vault can’t take this much ${symbol} right now`;
  return stop.message;
}

export function SwapFlow({ onClose, onBack, onAdd, trade }: { onClose: () => void; onBack?: () => void; /** Opens Add money, when there is no cash to buy with. */ onAdd?: () => void; trade?: Trade }) {
  const p = usePalette();
  const { prefs, startNetwork, hidden } = useSession();
  const { pots: readPots, swapCoins, quoteSwap, planSwap, swap, quoteFar, planFar } = useMoney();
  const { start: startFar } = useFarBuys();
  const chains = useChains();
  const [step, setStep] = useState<Step>('amount');
  const [vaults, setVaults] = useState<From[] | null>(null);
  const [readError, setReadError] = useState(false);
  /** The one picked, or the one offered first until then. */
  const [picked, setPicked] = useState<string | null>(null);
  const [toAt, setToAt] = useState(0);
  const [typed, setTyped] = useState('0');
  /** The last quote's answer, for the inputs it was asked with. */
  const [got, setGot] = useState<{ key: string; quote: SwapQuoteView | null; stop: SwapStop | null } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [plan, setPlan] = useState<SwapPlan | null>(null);
  const [farPlan, setFarPlan] = useState<FarPlan | null>(null);
  /** The buy that is making the trip. */
  const [far, setFar] = useState<string | null>(null);
  const [result, setResult] = useState<SwapResult | null>(null);
  const [denied, setDenied] = useState(0);
  // Bumped when a swap fails, so the slider comes back to the start.
  const [fails, setFails] = useState(0);

  // What there is to swap: pots on networks where swaps run, each with the coins it can go to.
  // Read once: both functions are rebuilt on every balance refresh, and a re-read would reset the pick.
  const canRead = Boolean(readPots && swapCoins);
  useEffect(() => {
    if (!readPots || !swapCoins) return;
    let live = true;
    (async () => {
      const list = (await readPots()).filter((x) => x.largestWei > 0n && x.net.vault !== 'old' && (!trade || (trade.side === 'buy' ? x.stable : x.token.symbol === trade.coin)));
      const byNet = new Map<number, MoneyToken[]>();
      for (const chainId of new Set(list.map((x) => x.net.chainId))) byNet.set(chainId, await swapCoins(chainId).catch(() => []));
      const usable: From[] = [];
      for (const pot of list) {
        const coins = byNet.get(pot.net.chainId) ?? [];
        if (!coins.some((t) => t.address.toLowerCase() === pot.token.address.toLowerCase())) continue;
        const to = coins.filter((t) => !same(t.address, pot.token.address) && (!trade || (trade.side === 'buy' ? t.symbol === trade.coin : isCash(pot, t))));
        if (to.length) usable.push({ pot, to });
      }
      // Cash anywhere else buys it as well, when the bridge takes it to where the coin trades.
      const land = buyLand(trade);
      const coin = land && coinAt(land, trade!.coin);
      if (land && coin) {
        for (const pot of list) if (!usable.some((x) => x.pot === pot) && pot.net.chainId !== land.chainId && bridgeable(pot.net.chainId, pot.token.symbol)) usable.push({ pot, to: [coin], land });
      }
      const worth = (x: From) => Number(formatUnits(x.pot.largestWei, x.pot.token.decimals));
      const here = (x: From) => !x.land && worth(x) >= ENOUGH_HERE;
      if (trade) usable.sort((a, b) => Number(lastResort(a.pot.net.chainId)) - Number(lastResort(b.pot.net.chainId)) || Number(here(b)) - Number(here(a)) || worth(b) - worth(a));
      return usable;
    })().then(
      (usable) => {
        if (!live) return;
        setVaults(usable);
      },
      () => live && setReadError(true),
    );
    return () => {
      live = false;
    };
  }, [canRead]); // eslint-disable-line react-hooks/exhaustive-deps

  // Private accounts on Solana and Starknet open in their own time, so what they hold joins the end of the list when it is read.
  const { accounts, known, status, act } = chains;
  const froms = useMemo<From[] | null>(() => {
    if (vaults && trade?.side === 'sell') return [...vaults, ...soldFromSolana(accounts, trade.coin)];
    const over = buyLand(trade);
    if (!vaults || !over) return vaults;
    return [...vaults, ...onSolana(accounts, over, trade!.coin), ...onStarknet(accounts, over, trade!.coin, act)];
  }, [vaults, accounts, trade, act]);
  // First offered: Home's network, else the first with enough to be worth it, else the first there is.
  const home = froms?.findIndex((x) => x.pot.net.name === startNetwork && !(trade && (x.land || lastResort(x.pot.net.chainId)))) ?? -1;
  const enough = trade ? (froms?.findIndex((x) => Number(formatUnits(x.pot.largestWei, x.pot.token.decimals)) >= ENOUGH_HERE) ?? -1) : -1;
  // By what it is, never by its place: more join the list as they are read.
  const chosen = picked === null ? -1 : (froms?.findIndex((x) => keyOfFrom(x) === picked) ?? -1);
  const at = chosen >= 0 ? chosen : (home >= 0 ? home : Math.max(0, enough));
  const waiting = froms?.length === 0 && (trade?.side === 'buy' || Boolean(trade && sellsAcross('Solana', trade.coin))) && known > accounts.length && status === 'reading';
  const from = froms?.[at] ?? null;
  const pot = from?.pot ?? null;
  const land = from?.land ?? null;
  const solAccounts = accounts.filter((a) => a.chain === 'solana' && a.address);
  /** SOL is bought into a private account on Solana: the one that has some already, else the first. */
  const intoSolana = buyLand(trade)?.chainId === SOLANA_ID;
  const holder = intoSolana ? (solAccounts.find((a) => (a.balances.sol ?? 0n) > 0n) ?? solAccounts[0] ?? null) : null;
  /** Everything a trip from another network is asked with. */
  const trip = () => ({ ...paying, amountWei: amount, land: land!, coin: trade!.coin, name: trade!.name, ...(trade!.side === 'sell' ? { sale: true as const } : {}), ...(holder ? { into: { id: holder.id, address: holder.address, had: holder.waiting?.sol ?? 0n } } : {}) });
  const paying = from?.solana ? { solana: from.solana } : from?.starknet ? { starknet: from.starknet } : { chainId: pot?.net.chainId ?? 0, symbol: pot?.token.symbol ?? '' };
  const to = from ? (from.to[toAt % from.to.length] ?? null) : null;
  const amount = (() => {
    if (!pot) return 0n;
    try {
      return parseUnits(typed, pot.token.decimals);
    } catch {
      return 0n;
    }
  })();
  const over = pot ? amount > pot.largestWei : false;
  // What the quote is for; nothing to quote while the amount is empty or too much.
  const key = pot && to && amount > 0n && !over ? `${pot.net.chainId}:${pot.token.address}:${to.address}:${amount}` : null;
  const answer = got && got.key === key ? got : null;
  const quote = answer?.quote ?? null;
  const stop = answer?.stop ?? null;
  const quoting = Boolean(key) && !answer;

  // The quote follows the amount, a moment after typing stops.
  useEffect(() => {
    if (step !== 'amount' || !quoteSwap || !pot || !to || !key) return;
    let live = true;
    const t = setTimeout(() => {
      const asked = land && trade && quoteFar ? quoteFar(trip()) : quoteSwap({ chainId: pot.net.chainId, from: pot.token.symbol, to: to.symbol, amountWei: amount });
      asked.then(
        (q) => live && setGot({ key, quote: q.quote, stop: q.stop }),
        (e) => live && setGot({ key, quote: null, stop: { code: 'quote_failed', message: e instanceof Error ? e.message : String(e) } }),
      );
    }, 450);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [key, step]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'checking') return;
    if (!pot || !to || !quote || !planSwap || (land && trade && !planFar)) {
      // Nothing to do it with just now: said, and never waited for behind a locked page.
      const t = setTimeout(() => {
        setProblem(UNREAD);
        setStep('amount');
      }, 0);
      return () => clearTimeout(t);
    }
    let live = true;
    if (land && trade) {
      planFar!(trip()).then(
        (made) => {
          if (!live) return;
          setFarPlan(made);
          setProblem(made.dryRun.ok ? null : (made.dryRun.detail ?? 'The network says this would fail.'));
          setStep('review');
        },
        (e) => {
          if (!live) return;
          setProblem(e instanceof Error ? e.message : String(e));
          setStep('amount');
        },
      );
      return () => {
        live = false;
      };
    }
    planSwap({ chainId: pot.net.chainId, from: pot.token.symbol, to: to.symbol, amountWei: amount, quote }).then(
      (made) => {
        if (!live) return;
        setPlan(made);
        setProblem(made.dryRun.ok ? null : (made.dryRun.detail ?? 'The network says this would fail.'));
        setStep('review');
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setStep('amount');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'swapping') return;
    if (land ? !farPlan || !startFar || !planFar : !plan || !swap) {
      // Nothing to do it with just now: said, and never waited for behind a locked page.
      const t = setTimeout(() => {
        setProblem(UNREAD);
        setFails((n) => n + 1);
        setStep('review');
      }, 0);
      return () => clearTimeout(t);
    }
    let live = true;
    if (land) {
      (async () => {
        const now = await freshSale(farPlan!, () => planFar!(trip()));
        if (!live) return null;
        setFarPlan(now.plan);
        if (now.moved) throw new Error('The price moved while you were looking. This is what you’d get now.');
        return startFar!(now.plan);
      })().then(
        (id) => live && id && setFar(id),
        (e) => {
          if (!live) return;
          setProblem(e instanceof Error ? e.message : String(e));
          setFails((n) => n + 1);
          setStep('review');
        },
      );
      return () => {
        live = false;
      };
    }
    swap!(plan!).then(
      (r) => {
        if (!live) return;
        // It went through, and the vault doesn't show yet whether as the swap or as its refund.
        if (r.unseen) {
          setProblem('The network took it, and your balance doesn’t show yet how it went. It will in a moment.');
          return setStep('unsure');
        }
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setResult(r);
        setStep('done');
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setFails((n) => n + 1);
        setStep(notConfirmed(e) ? 'unsure' : e instanceof SwapEnded ? 'ended' : 'review');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  if (far) return <FarBuyPage id={far} onClose={onClose} />;

  const page = trade ? `${trade.side === 'buy' ? 'Buy' : 'Sell'} ${trade.name}` : 'Swap';
  if (!froms || !pot || !to) {
    if (froms && !readError && !waiting) {
      const where = trade ? orList(trade.on) : '';
      const crosses = Boolean(buyLand(trade));
      const cashThere = intoSolana && solAccounts.some((a) => CHAIN_ASSETS.solana.some((t) => t.stable && (a.balances[t.id] ?? 0n) > 0n));
      return trade?.side === 'sell' ? (
        <FlatPage stepKey="nothing" title={`No ${trade.coin} to sell`} sub="It shows here once some is in your private balance." onClose={onBack ?? onClose} />
      ) : trade ? (
        <FlatPage
          stepKey="nothing"
          title="Add cash first"
          sub={cashThere ? `Cash on Solana can’t buy ${trade.coin} yet. Add some on another network, like Base, and it buys ${trade.coin} from there.` : `${trade.name} is bought with the cash in your private balance${crosses ? '' : ` on ${where}`}. There is none ${crosses ? 'yet' : 'there yet'}.`}
          onClose={onBack ?? onClose}
          footer={onAdd ? <View style={{ gap: 10 }}><Button label="Add money" large onPress={onAdd} /><Button label="Not now" kind="quiet" large onPress={onBack ?? onClose} /></View> : undefined}
        />
      ) : (
        <FlatPage stepKey="nothing" title="Nothing to swap yet" sub="Add money to your private balance, then come back." onClose={onClose} />
      );
    }
    return (
      <Tray page title={page} stepKey="loading" onClose={onClose} onBack={onBack}>
        {readError ? (
          <T size={14} tone="danger" announce style={{ marginTop: 26 }}>
            {"Couldn't read your balance. Check your connection and try again."}
          </T>
        ) : (
          <AmountSkeleton />
        )}
      </Tray>
    );
  }

  if (intoSolana && !holder) {
    const failed = chains.failed.some((f) => f.chain === 'solana');
    if (!failed && chains.settled && status !== 'reading') return <OpenChainAccount only="solana" why={`${trade!.coin} is kept in a private account of its own on Solana. Open it once, then buy.`} onClose={onClose} onBack={onBack} onOpened={() => {}} />;
    return (
      <Tray page title={page} stepKey="loading" onClose={onClose} onBack={onBack} footer={failed ? <Button label="Try again" large onPress={chains.refresh} /> : undefined}>
        {failed ? (
          <T size={14} tone="danger" announce style={{ marginTop: 26 }}>
            {`Solana didn’t answer. Your account there is safe. ${trade!.coin} can be bought once it can be read.`}
          </T>
        ) : (
          <AmountSkeleton />
        )}
      </Tray>
    );
  }

  const sym = pot.token.symbol;
  const doing = !trade ? 'swapping' : trade.side === 'buy' ? 'buying' : 'selling';
  const done = !trade ? 'swapped' : trade.side === 'buy' ? 'bought' : 'sold';
  const Done = `${done[0]!.toUpperCase()}${done.slice(1)}`;
  const chain = networkNamed(pot.net.name).logo;

  if (step === 'from') {
    return (
    <Tray page title={trade?.side === 'sell' ? 'Sell from' : trade ? 'Pay with' : 'You pay'} stepKey="from" onClose={onClose} onBack={() => setStep('amount')}>
        <View style={{ paddingTop: 12 }}>
          {froms.map((x, i) => (
            <Pick
              key={`${x.pot.net.chainId}:${x.pot.token.address}`}
              first={i === 0}
              picture={<CoinOn logo={tokenLogo(x.pot.token.symbol)} badge={networkNamed(x.pot.net.name).logo} size={40} on={p.bg} />}
              title={x.pot.token.symbol}
              sub={`${hidden ? 'On' : `${x.pot.stable ? asCash(x.pot.largestWei, x.pot.token.decimals) : ofCoin(x.pot.largestWei, x.pot.token.decimals, x.pot.token.symbol)} on`} ${x.pot.net.name}${x.land && froms.some((y) => !y.land) ? ', takes longer' : ''}`}
              spoken={`${x.pot.token.symbol} on ${x.pot.net.name}`}
              chosen={i === at}
              onPress={() => {
                if (i !== at) {
                  setPicked(keyOfFrom(x));
                  setToAt(0);
                }
                setStep('amount');
              }}
            />
          ))}
        </View>
      </Tray>
    );
  }

  if (step === 'to') {
    return (
      <Tray page title="You get" stepKey="to" onClose={onClose} onBack={() => setStep('amount')}>
        <View style={{ paddingTop: 12 }}>
          {from!.to.map((t, i) => (
            <Pick
              key={t.address}
              first={i === 0}
              picture={<CoinOn logo={tokenLogo(t.symbol)} badge={chain} size={40} on={p.bg} />}
              title={t.symbol}
              sub={`On ${pot.net.name}`}
              spoken={`${t.symbol} on ${pot.net.name}`}
              chosen={i === toAt % from!.to.length}
              onPress={() => {
                setToAt(i);
                setStep('amount');
              }}
            />
          ))}
        </View>
      </Tray>
    );
  }

  if (step === 'amount') {
    // What would fit is counted in the other network's cash when the money has to cross.
    const fitsIn = land ? null : (stop?.maxIn ?? stop?.fitsIn ?? null);
    const ready = amount > 0n && !over && Boolean(quote) && !stop && !quoting;
    const most = pot.stable ? asCash(pot.largestWei, pot.token.decimals) : `${ofCoin(pot.largestWei, pot.token.decimals, sym)} ${sym}`;
    // One trade spends one payment that came in, so the most at once can be less than all of it.
    const split = pot.totalWei > pot.largestWei;
    const wrong = over ? `Up to ${most} at once` : stop ? stopLine(stop, trade, land?.name ?? pot.net.name, land?.symbol ?? sym) : problem;
    const line = hidden ? 'Balance hidden' : trade ? `${split ? 'Up to ' : ''}${most} ${split ? 'at once' : trade.side === 'buy' ? 'to spend' : 'to sell'}` : `${ofCoin(pot.largestWei, pot.token.decimals, sym)} ${sym} to swap`;
    const places = pot.stable ? 2 : 6;
    return (
      <AmountPage
        title={page}
        onClose={onClose}
        onBack={onBack}
        places={places}
        typed={typed}
        onType={(n) => {
          setTyped(n);
          setProblem(null);
        }}
        prefix={pot.stable ? '$' : ''}
        line={wrong ?? line}
        wrong={Boolean(wrong)}
        onMax={() => setTyped(typedOf(pot.largestWei, pot.token.decimals, places))}
        ready={ready}
        onNext={() => {
          setProblem(null);
          setPicked(from ? keyOfFrom(from) : null);
          setStep('checking');
        }}>
        <Picks>
          <Pick first picture={<CoinOn logo={tokenLogo(sym)} badge={chain} />} title={trade?.side === 'sell' ? `Sell ${sym}` : trade ? `Pay with ${sym}` : `You pay ${sym}`} sub={`On ${pot.net.name}`} spoken={`From ${sym} on ${pot.net.name}`} onPress={froms.length > 1 ? () => setStep('from') : undefined} />
          <Pick
            picture={<CoinOn logo={tokenLogo(to.symbol)} badge={land ? networkNamed(land.name).logo : chain} />}
            title={`You get ${to.symbol}`}
            sub={quoting ? 'Asking for a price' : quote && !hidden ? `About ${ofCoin(quote.amountOut, to.decimals, to.symbol)} ${to.symbol}${land ? `, on ${land.name}` : ''}` : 'Shown before you slide'}
            spoken={`To ${to.symbol}`}
            onPress={from!.to.length > 1 ? () => setStep('to') : undefined}
          />
        </Picks>
        {fitsIn && BigInt(fitsIn) > 0n ? (
          <Press haptic="select" onPress={() => setTyped(typedOf(BigInt(fitsIn), pot.token.decimals, places))} style={{ alignSelf: 'flex-start', paddingHorizontal: 16, height: 36, borderRadius: 18, justifyContent: 'center', backgroundColor: p.surface }}>
            <T size={13} weight="medium">
              {`Use ${ofCoin(BigInt(fitsIn), pot.token.decimals, sym)} ${sym}`}
            </T>
          </Press>
        ) : null}
      </AmountPage>
    );
  }

  if (land && trade && ((step === 'checking' && quote) || ((step === 'review' || step === 'swapping') && farPlan))) {
    const made = step === 'checking' ? null : farPlan;
    const gets = made?.quote.amountOut ?? quote!.amountOut;
    const gives = `${exact(amount, pot.token.decimals, sym)} ${sym}`;
    const lost = made ? made.moving : null;
    const stop = from?.starknet ? stopFor(land) : null;
    // Leaving Starknet costs the same whatever the amount, so its fees are told as one sum of money.
    const kept = made?.starknet
      ? Number(formatUnits(made.starknet.costs.gloam, pot.token.decimals)) + (Number(formatUnits(made.fee.receives, pot.token.decimals)) * made.fee.bps + Number(formatUnits(made.lands, made.home.cash.decimals)) * made.quote.feeBps) / 10_000
      : null;
    const selling = trade.side === 'sell';
    const seen = holder
      ? from?.starknet
        ? `They see this much reach your Gloam wallet on ${stop?.net.name ?? land.name}, and your Solana account get ${to.symbol}. Not which Starknet account it left.`
        : `They see a vault on ${pot.net.name} pay and your Solana account get ${to.symbol}. Not which private balance paid.`
      : selling
      ? `They see your Solana account send it and about this much ${to.symbol} reach your Gloam wallet on ${land.name}, so the two can be linked.`
      : from?.solana
      ? `They see your Solana account send it and your Gloam wallet add it on ${land.name}, so the two can be linked.`
      : from?.starknet
        ? `They see this much reach your Gloam wallet${stop ? ` on ${stop.net.name}, and then on ${land.name}` : ` on ${land.name}`}. Not which Starknet account it left.`
        : 'They see your Gloam wallet add it there.';
    return (
      <ReviewPage
        onClose={onClose}
        onBack={step === 'swapping' ? undefined : () => setStep('amount')}
        locked={step === 'swapping'}
        picture={
          <>
            <CoinOn logo={tokenLogo(sym)} badge={chain} size={52} />
            <View style={{ marginLeft: -6 }}>
              <CoinOn logo={tokenLogo(to.symbol)} badge={networkNamed(land.name).logo} size={52} />
            </View>
          </>
        }
        amount={`${ofCoin(gets, to.decimals, to.symbol)} ${to.symbol}`}
        sub={`About what you get, on ${land.name}`}
        problem={problem}
        denied={denied}
        action={
          !made || made.dryRun.ok ? (
            <SlideToConfirm
              key={`${denied}-${fails}`}
              label={`Slide to ${trade.side}`}
              sealing={!made}
              working={step === 'swapping' ? `Leaving ${pot.net.name}` : undefined}
              onDone={async () => {
                if (!farPlan) return;
                if (prefs.faceId && !(await confirmWithBiometrics(`Confirm: ${trade.side} ${trade.coin}`))) {
                  setDenied((d) => d + 1);
                  return;
                }
                setProblem(null);
                setStep(MONEY_SEND_LIVE ? 'swapping' : 'checked');
              }}
            />
          ) : (
            <Button label="Back" kind="secondary" large onPress={() => setStep('amount')} />
          )
        }>
        <OthersSee front={`${gives} moves to ${land.name}`} says={selling || holder ? seen : `${seen} The buy has no name on it, but its size and time could hint at you.`} />
        <View>
          <Fact first label={selling ? 'You sell' : 'You pay'} value={gives} />
          <Fact label="Gloam's fees" value={!made ? 'Working it out' : kept === null ? `${feePercent(made.fee.bps + made.cut.bps + made.quote.feeBps)} in all` : `About $${(kept + made.cut.usd).toFixed(2)}`} />
          <Fact label="Moving it" value={lost === null ? 'Working it out' : lost < 0.01 ? 'Under $0.01' : `About $${lost.toFixed(2)}`} />
          <Fact label="Takes" value={stop ? 'About 5 min' : from?.starknet ? 'About 3 min' : 'About 2 min'} />
          <T size={13} tone="soft" style={{ marginTop: 6 }}>
            {selling
              ? 'The price can move a little until it gets there, usually within a minute.'
              : holder && !stop
              ? 'The price can move a little on the way. The bridge has your Gloam wallet, in case it must give the money back.'
              : holder
              ? `Your money goes through ${stop!.net.name}. If the price goes up more than ${PRICE_ROOM_PERCENT}% on the way, it isn’t bought, and the money stays private in your balance there.`
              : `Your money goes ${stop ? `through ${stop.net.name} to ${land.name}` : `to ${land.name} first`}, where ${trade.name} trades. If the price goes up more than ${PRICE_ROOM_PERCENT}% on the way, it isn't bought, and the money stays private in your balance there.`}
          </T>
        </View>
      </ReviewPage>
    );
  }

  // Review opens at once on the quote, the slider locked with the seal turning while the swap is sealed.
  if ((step === 'checking' && quote) || ((step === 'review' || step === 'swapping') && plan)) {
    const view = step === 'checking' ? null : plan;
    const q = (view?.quote ?? quote) as SwapQuoteView;
    const gets = view?.swap ? BigInt(view.swap.amountOut) : q.amountOut;
    const gives = `${exact(view?.amountWei ?? amount, pot.token.decimals, sym)} ${sym}`;
    return (
      <ReviewPage
        onClose={onClose}
        onBack={step === 'swapping' ? undefined : () => setStep('amount')}
        locked={step === 'swapping'}
        picture={
          <>
            <CoinOn logo={tokenLogo(sym)} size={52} />
            <View style={{ marginLeft: -12, borderRadius: 29, borderWidth: 3, borderColor: p.bg }}>
              <CoinOn logo={tokenLogo(to.symbol)} size={52} />
            </View>
          </>
        }
        amount={`${ofCoin(gets, to.decimals, to.symbol)} ${to.symbol}`}
        sub={`About what you get, on ${pot.net.name}`}
        problem={problem}
        denied={denied}
        action={
          !view || view.dryRun.ok ? (
            <SlideToConfirm
              key={`${denied}-${fails}`}
              label={trade ? `Slide to ${trade.side}` : 'Slide to swap'}
              sealing={!view}
              working={step === 'swapping' ? (view?.mode === 'split' ? `Setting it aside, then ${doing}` : `${doing[0]!.toUpperCase()}${doing.slice(1)} privately`) : undefined}
              onDone={async () => {
                if (!plan) return;
                if (prefs.faceId && !(await confirmWithBiometrics(trade ? `Confirm: ${trade.side} ${trade.coin}` : 'Confirm this swap'))) {
                  setDenied((d) => d + 1);
                  return;
                }
                setProblem(null);
                setStep(MONEY_SEND_LIVE ? 'swapping' : 'checked');
              }}
            />
          ) : (
            <Button label="Back" kind="secondary" large onPress={() => setStep('amount')} />
          )
        }>
        <OthersSee front={`${gives} › ${ofCoin(gets, to.decimals, to.symbol)} ${to.symbol}`} says="Both coins and both amounts. Not that it was you." />
        <View>
          <Fact first label={trade?.side === 'sell' ? 'You sell' : trade ? 'You pay' : 'You give'} value={gives} />
          <Fact label="Fee" value={`${feePercent(q.feeBps)}, plus the pool's`} />
          {q.impactBps != null && q.impactBps >= 50 ? <Fact label="Price impact" value={`${(q.impactBps / 100).toFixed(2)}%`} /> : null}
          {view?.mode === 'split' ? (
            <T size={13} tone="soft">
              {`This sets the amount aside first, then ${trade ? `${trade.side}s it` : 'swaps it'}. Two steps, about a minute.`}
            </T>
          ) : null}
        </View>
      </ReviewPage>
    );
  }

  if (step === 'checked') {
    return (
      <CheckedNotSent text={`The proofs were made on this phone and ${pot.net.name} accepted them in a dry run. Sending is off in this build, so nothing was ${trade ? (trade.side === 'buy' ? 'bought' : 'sold') : 'swapped'}.`} onClose={onClose} />
    );
  }

  if (step === 'unsure') return <NotConfirmed text={problem} onClose={onClose} />;
  if (step === 'ended') return <FlatPage stepKey="ended" title={`Not ${done}`} sub={problem ?? undefined} onClose={onClose} />;

  const refunded = Boolean(result?.refunded);
  if (refunded) return <FlatPage stepKey="done" title={trade ? `Not ${done}` : 'Swap refunded'} sub={`It didn’t go through, so ${ofCoin(result!.amountOutWei, pot.token.decimals, sym)} ${sym} came back to your private balance.`} onClose={onClose} />;
  return (
    <EndPage
      front={<CoinOn logo={tokenLogo(to.symbol)} size={92} />}
      big={Boolean(result)}
      title={!result ? Done : hidden ? '••••' : `${ofCoin(result.amountOutWei, to.decimals, to.symbol)} ${to.symbol}`}
      sub={result ? `${Done}, and in your private balance` : 'It shows in your balance once it lands.'}
      onClose={onClose}
    />
  );
}
