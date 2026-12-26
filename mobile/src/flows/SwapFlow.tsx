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
import { MONEY_SEND_LIVE } from '@/data/flags';
import { networkNamed } from '@/data/networks';
import type { MoneyToken } from '@/money/config';
import { notConfirmed } from '@/money/landing';
import { useMoney } from '@/money/MoneyProvider';
import type { SwapStop } from '@/money/prover/types';
import { feePercent, type Pot } from '@/money/spend';
import type { SwapPlan, SwapQuoteView, SwapResult } from '@/money/swap';
import { tokenLogo } from '@/money/tokenLogo';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

type Step = 'amount' | 'from' | 'to' | 'checking' | 'review' | 'swapping' | 'checked' | 'unsure' | 'done';

/** A swap's "from": a pot with money on a network where swaps run, and the coins it can go to there. */
type From = { pot: Pot; to: MoneyToken[] };

/** A token amount, two decimals, cut down; dust shows as <0.01. */
function two(v: bigint, decimals: number): string {
  if (v > 0n && v * 100n < 10n ** BigInt(decimals)) return '<0.01';
  const [whole, frac = ''] = formatUnits(v, decimals).split('.');
  const cut = frac.slice(0, 2).replace(/0+$/, '');
  return cut ? `${whole}.${cut}` : whole;
}


export function SwapFlow({ onClose }: { onClose: () => void }) {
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
      const list = (await readPots()).filter((x) => x.largestWei > 0n);
      const byNet = new Map<number, MoneyToken[]>();
      for (const chainId of new Set(list.map((x) => x.net.chainId))) byNet.set(chainId, await swapCoins(chainId).catch(() => []));
      const usable: From[] = [];
      for (const pot of list) {
        const coins = byNet.get(pot.net.chainId) ?? [];
        if (!coins.some((t) => t.address.toLowerCase() === pot.token.address.toLowerCase())) continue;
        const to = coins.filter((t) => t.address.toLowerCase() !== pot.token.address.toLowerCase());
        if (to.length) usable.push({ pot, to });
      }
      return usable;
    })().then(
      (usable) => {
        if (!live) return;
        setFroms(usable);
        const i = usable.findIndex((x) => x.pot.net.name === startNetwork);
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
        setStep(notConfirmed(e) ? 'unsure' : 'review');
      },
    );
    return () => {
      live = false;
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!froms || !pot || !to) {
    if (froms && !readError) return <FlatPage stepKey="nothing" title="Nothing to swap yet" sub="Private swaps run on Robinhood Chain and Tempo. Add money there, then come back." onClose={onClose} />;
    return (
      <Tray page title="Swap" stepKey="loading" onClose={onClose}>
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
  const chain = networkNamed(pot.net.name).logo;

  if (step === 'from') {
    return (
      <Tray page title="You pay" stepKey="from" onClose={onClose} onBack={() => setStep('amount')}>
        <View style={{ paddingTop: 12 }}>
          {froms.map((x, i) => (
            <Pick
              key={`${x.pot.net.chainId}:${x.pot.token.address}`}
              first={i === 0}
              picture={<CoinOn logo={tokenLogo(x.pot.token.symbol)} badge={networkNamed(x.pot.net.name).logo} size={40} on={p.bg} />}
              title={x.pot.token.symbol}
              sub={hidden ? `On ${x.pot.net.name}` : `${two(x.pot.largestWei, x.pot.token.decimals)} on ${x.pot.net.name}`}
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
    const wrong = over ? `Up to ${two(pot.largestWei, pot.token.decimals)} in one swap` : (stop?.message ?? problem);
    return (
      <AmountPage
        title="Swap"
        onClose={onClose}
        typed={typed}
        onType={(n) => {
          setTyped(n);
          setProblem(null);
        }}
        prefix={pot.stable ? '$' : ''}
        line={wrong ?? (hidden ? 'Balance hidden' : `${two(pot.largestWei, pot.token.decimals)} ${sym} to swap`)}
        wrong={Boolean(wrong)}
        onMax={() => setTyped(two(pot.largestWei, pot.token.decimals).replace('<0.01', '0'))}
        ready={ready}
        onNext={() => {
          setProblem(null);
          setStep('checking');
        }}>
        <Picks>
          <Pick first picture={<CoinOn logo={tokenLogo(sym)} badge={chain} />} title={`You pay ${sym}`} sub={`On ${pot.net.name}`} spoken={`From ${sym} on ${pot.net.name}`} onPress={froms.length > 1 ? () => setStep('from') : undefined} />
          <Pick
            picture={<CoinOn logo={tokenLogo(to.symbol)} badge={chain} />}
            title={`You get ${to.symbol}`}
            sub={quoting ? 'Asking for a price' : quote && !hidden ? `About ${two(quote.amountOut, to.decimals)} ${to.symbol}` : 'Shown before you slide'}
            spoken={`To ${to.symbol}`}
            onPress={from!.to.length > 1 ? () => setStep('to') : undefined}
          />
        </Picks>
        {fitsIn && BigInt(fitsIn) > 0n ? (
          <Press haptic="select" onPress={() => setTyped(two(BigInt(fitsIn), pot.token.decimals).replace('<0.01', '0'))} style={{ alignSelf: 'flex-start', paddingHorizontal: 16, height: 36, borderRadius: 18, justifyContent: 'center', backgroundColor: p.surface }}>
            <T size={13} weight="medium">
              {`Use ${two(BigInt(fitsIn), pot.token.decimals)} ${sym}`}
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
    const gives = `${two(view?.amountWei ?? amount, pot.token.decimals)} ${sym}`;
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
        amount={`${two(gets, to.decimals)} ${to.symbol}`}
        sub={`About what you get, on ${pot.net.name}`}
        problem={problem}
        denied={denied}
        action={
          !view || view.dryRun.ok ? (
            <SlideToConfirm
              key={`${denied}-${fails}`}
              label="Slide to swap"
              sealing={!view}
              working={step === 'swapping' ? (view?.mode === 'split' ? 'Setting it aside, then swapping' : 'Swapping privately') : undefined}
              onDone={async () => {
                if (!plan) return;
                if (prefs.faceId && !(await confirmWithBiometrics('Confirm this swap'))) {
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
        <OthersSee front={`${gives} › ${two(gets, to.decimals)} ${to.symbol}`} says="Both coins and both amounts. Not that it was you." />
        <View>
          <Fact first label="You give" value={gives} />
          <Fact label="Fee" value={`${feePercent(q.feeBps)}, plus the pool's`} />
          {q.impactBps != null && q.impactBps >= 50 ? <Fact label="Price impact" value={`${(q.impactBps / 100).toFixed(2)}%`} /> : null}
          {view?.mode === 'split' ? (
            <T size={13} tone="soft">
              This sets the amount aside first, then swaps it. Two steps, about a minute.
            </T>
          ) : null}
        </View>
      </ReviewPage>
    );
  }

  if (step === 'checked') {
    return (
      <CheckedNotSent text={`The proofs were made on this phone and ${pot.net.name} accepted them in a dry run. Sending is off in this build, so nothing was swapped.`} onClose={onClose} />
    );
  }

  if (step === 'unsure') return <NotConfirmed text={problem} onClose={onClose} />;

  const refunded = Boolean(result?.refunded);
  if (refunded) return <FlatPage stepKey="done" title="Swap refunded" sub={`The swap didn't go, so ${two(result!.amountOutWei, pot.token.decimals)} ${sym} came back to your private balance.`} onClose={onClose} />;
  return (
    <EndPage
      front={<CoinOn logo={tokenLogo(to.symbol)} size={92} />}
      big={Boolean(result)}
      title={!result ? 'Swapped' : hidden ? '••••' : `${two(result.amountOutWei, to.decimals)} ${to.symbol}`}
      sub={result ? 'Swapped, and in your private balance' : 'It shows in your balance once it lands.'}
      onClose={onClose}
    />
  );
}
