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
 * Invest opens it as a trade: cash into one coin, or that coin back into cash.
 */
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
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
import { exact, ofCoin } from '@/data/amounts';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { networkNamed } from '@/data/networks';
import { type MoneyToken } from '@/money/config';
import { notConfirmed } from '@/money/landing';
import { useMoney } from '@/money/MoneyProvider';
import type { SwapStop } from '@/money/prover/types';
import { feePercent, type Pot } from '@/money/spend';
import { SwapEnded, type SwapPlan, type SwapQuoteView, type SwapResult } from '@/money/swap';
import { tokenLogo } from '@/money/tokenLogo';
import { lastResort } from '@/money/useTradable';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

type Step = 'amount' | 'from' | 'to' | 'checking' | 'review' | 'swapping' | 'checked' | 'unsure' | 'ended' | 'done';

/** A swap's "from": a pot with money on a network where swaps run, and the coins it can go to there. */
type From = { pot: Pot; to: MoneyToken[] };

/** One coin bought with cash, or sold for it. `on`: the networks where it trades. */
export type Trade = { side: 'buy' | 'sell'; coin: string; name: string; on: string[] };

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isCash = (x: Pot, t: MoneyToken) => x.net.stables.some((s) => same(s.address, t.address));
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
  const { pots: readPots, swapCoins, quoteSwap, planSwap, swap } = useMoney();
  const [step, setStep] = useState<Step>('amount');
  const [froms, setFroms] = useState<From[] | null>(null);
  const [readError, setReadError] = useState(false);
  const [at, setAt] = useState(0);
  const [toAt, setToAt] = useState(0);
  const [typed, setTyped] = useState('0');
  /** The last quote's answer, for the inputs it was asked with. */
  const [got, setGot] = useState<{ key: string; quote: SwapQuoteView | null; stop: SwapStop | null } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [plan, setPlan] = useState<SwapPlan | null>(null);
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
      const worth = (x: From) => Number(formatUnits(x.pot.largestWei, x.pot.token.decimals));
      if (trade) usable.sort((a, b) => Number(lastResort(a.pot.net.chainId)) - Number(lastResort(b.pot.net.chainId)) || worth(b) - worth(a));
      return usable;
    })().then(
      (usable) => {
        if (!live) return;
        setFroms(usable);
        const i = usable.findIndex((x) => x.pot.net.name === startNetwork && !(trade && lastResort(x.pot.net.chainId)));
        setAt(Math.max(0, i));
      },
      () => live && setReadError(true),
    );
    return () => {
      live = false;
    };
  }, [canRead]); // eslint-disable-line react-hooks/exhaustive-deps

  const from = froms?.[at] ?? null;
  const pot = from?.pot ?? null;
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
      quoteSwap({ chainId: pot.net.chainId, from: pot.token.symbol, to: to.symbol, amountWei: amount }).then(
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
    if (step !== 'checking' || !pot || !to || !quote || !planSwap) return;
    let live = true;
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
    if (step !== 'swapping' || !plan || !swap) return;
    let live = true;
    swap(plan).then(
      (r) => {
        if (!live) return;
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

  const page = trade ? `${trade.side === 'buy' ? 'Buy' : 'Sell'} ${trade.name}` : 'Swap';
  if (!froms || !pot || !to) {
    if (froms && !readError) {
      const where = trade ? orList(trade.on) : '';
      return trade?.side === 'sell' ? (
        <FlatPage stepKey="nothing" title={`No ${trade.coin} to sell`} sub="It shows here once some is in your private balance." onClose={onBack ?? onClose} />
      ) : trade ? (
        <FlatPage
          stepKey="nothing"
          title="Add cash first"
          sub={`${trade.name} is bought with the cash in your private balance on ${where}. There is none there yet.`}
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
              sub={hidden ? `On ${x.pot.net.name}` : `${ofCoin(x.pot.largestWei, x.pot.token.decimals, x.pot.token.symbol)} on ${x.pot.net.name}`}
              spoken={`${x.pot.token.symbol} on ${x.pot.net.name}`}
              chosen={i === at}
              onPress={() => {
                if (i !== at) {
                  setAt(i);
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
    const fitsIn = stop?.maxIn ?? stop?.fitsIn ?? null;
    const ready = amount > 0n && !over && Boolean(quote) && !stop && !quoting;
    const most = `${pot.stable ? '$' : ''}${ofCoin(pot.largestWei, pot.token.decimals, sym)}${pot.stable ? '' : ` ${sym}`}`;
    // One trade spends one payment that came in, so the most at once can be less than all of it.
    const split = pot.totalWei > pot.largestWei;
    const wrong = over ? `Up to ${most} at once` : stop ? stopLine(stop, trade, pot.net.name, sym) : problem;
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
          setStep('checking');
        }}>
        <Picks>
          <Pick first picture={<CoinOn logo={tokenLogo(sym)} badge={chain} />} title={trade?.side === 'sell' ? `Sell ${sym}` : trade ? `Pay with ${sym}` : `You pay ${sym}`} sub={`On ${pot.net.name}`} spoken={`From ${sym} on ${pot.net.name}`} onPress={froms.length > 1 ? () => setStep('from') : undefined} />
          <Pick
            picture={<CoinOn logo={tokenLogo(to.symbol)} badge={chain} />}
            title={`You get ${to.symbol}`}
            sub={quoting ? 'Asking for a price' : quote && !hidden ? `About ${ofCoin(quote.amountOut, to.decimals, to.symbol)} ${to.symbol}` : 'Shown before you slide'}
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
