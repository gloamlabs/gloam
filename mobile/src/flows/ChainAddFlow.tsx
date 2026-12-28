/**
 * Add privately on Starknet: USDC that sits on the private account's own
 * address (sent there from any wallet or exchange) moved into its private
 * balance. The account approves the pool, Gloam's relay sends it, then one
 * proof deposits it and pays Gloam's fee from what is added, so the private
 * balance grows by the amount less the fee. Adding shows the account and the
 * amount on chain, as any deposit does. Nothing moves until the slide; the
 * add happens only with MONEY_SEND_LIVE on.
 */
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { AmountPage } from '@/components/AmountPage';
import { EndPage } from '@/components/EndPage';
import { Explorer } from '@/components/Explorer';
import { Fact } from '@/components/Facts';
import { placesFor } from '@/components/Keypad';
import { Skeleton } from '@/components/Loaders';
import { CheckedNotSent, NotConfirmed } from '@/components/NotConfirmed';
import { OthersSee } from '@/components/OthersSee';
import { CoinOn, Pick, Picks } from '@/components/Picks';
import { ReviewPage } from '@/components/ReviewPage';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { networkNamed } from '@/data/networks';
import { SolanaAdd } from '@/flows/SolanaAdd';
import { chains as engine } from '@/money/chains';
import { CHAIN_ASSETS, CHAIN_NETWORK, type ChainAsset } from '@/money/chains/assets';
import { useChains, type ChainAccount } from '@/money/chains/ChainsProvider';
import { parseUnits, unitsInput, unitsText } from '@/money/chains/rules';
import { tokenLogo } from '@/money/tokenLogo';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

type Step = 'form' | 'review' | 'adding' | 'checked' | 'done' | 'unsure';
type Relay = { on: boolean; funded: boolean; fee: bigint | null; max: bigint | null };

/** Makes money at a private account's own address private: Solana's in one go, with no fee; Starknet's by the amount. */
export function ChainAddFlow(props: { account: ChainAccount; onClose: () => void }) {
  return props.account.chain === 'solana' ? <SolanaAdd {...props} /> : <StarknetAdd {...props} />;
}

function StarknetAdd({ account, onClose }: { account: ChainAccount; onClose: () => void }) {
  const p = usePalette();
  const chains = useChains();
  const { prefs, hidden } = useSession();
  const net = CHAIN_NETWORK[account.chain];
  const asset: ChainAsset = CHAIN_ASSETS[account.chain].find((x) => (account.waiting?.[x.id] ?? 0n) > 0n) ?? CHAIN_ASSETS[account.chain][0];
  const onAccount = account.waiting?.[asset.id] ?? 0n;
  const [relay, setRelay] = useState<Relay | null>(null);
  const [amount, setAmount] = useState('');
  const [step, setStep] = useState<Step>('form');
  const [problem, setProblem] = useState<string | null>(null);
  const [denied, setDenied] = useState(0);
  const [done, setDone] = useState<{ explorer: string | null; got: bigint } | null>(null);

  useEffect(() => {
    let live = true;
    chains
      .act(account.id, () => engine.starknet.relay(account.id), false)
      .then((r) => {
        if (!live) return;
        const fee = r.fees[asset.id];
        const max = r.maxAdd?.[asset.id];
        setRelay({ on: r.on, funded: r.funded, fee: fee == null ? null : BigInt(fee), max: max == null ? null : BigInt(max) });
      })
      .catch(() => live && setRelay({ on: false, funded: false, fee: null, max: null }));
    return () => {
      live = false;
    };
    // the relay is read once per sheet; Starknet lists USDC only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.id]);

  const tokens = (u: bigint) => `${unitsText(u, asset.decimals, asset.stable)} ${asset.symbol}`;
  const fee = relay?.fee ?? 0n;
  // The most one add moves: what sits there, within the relay's cap on one approve.
  const most = relay?.max && relay.max > 0n && relay.max < onAccount ? relay.max : onAccount;
  const value = parseUnits(amount, asset.decimals);

  const stop: string | null = !relay
    ? 'Checking Gloam’s relay'
    : !relay.on || !relay.funded || relay.fee === null
      ? 'Paused for a moment. Try again shortly.'
      : !amount.trim() || !value
        ? 'Enter an amount'
        : value > onAccount
          ? `Your account holds ${tokens(onAccount)} that isn't private yet`
          : relay.max && relay.max > 0n && value > relay.max
            ? `One add moves at most ${tokens(relay.max)}`
            : value <= fee
              ? `More than Gloam’s fee of ${tokens(fee)}`
              : null;

  const add = async () => {
    if (!value || stop) return;
    if (prefs.faceId && !(await confirmWithBiometrics('Confirm the add'))) {
      setDenied((d) => d + 1);
      return;
    }
    setProblem(null);
    setDenied(0);
    if (!MONEY_SEND_LIVE) return setStep('checked');
    setStep('adding');
    try {
      const got = await chains.act(account.id, () => engine.starknet.add(account.id, asset.id, value, relay?.fee ?? undefined));
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setDone({ explorer: got.explorer, got: value - BigInt(got.fee) });
      setStep('done');
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      const message = e instanceof Error ? e.message : String(e);
      setProblem(message);
      setStep(/may still go through/i.test(message) ? 'unsure' : 'review');
    }
  };

  const logo = networkNamed(net).logo;

  if (step === 'done' && done) {
    return (
      <EndPage front={<CoinOn logo={tokenLogo(asset.symbol)} badge={networkNamed(net).logo} size={92} on={p.bg} />} big title={hidden ? '••••' : tokens(done.got)} sub={`Private now, in your balance on ${net}`} onClose={onClose}>
        {done.explorer ? <Explorer url={done.explorer} /> : null}
      </EndPage>
    );
  }

  if (step === 'checked') return <CheckedNotSent title="Not added" text="Sending is off in this build, so the money stays on your account." onClose={onClose} />;
  if (step === 'unsure') return <NotConfirmed text={problem ?? 'It may still go through. Check the balance before adding again.'} onClose={onClose} />;

  if (step === 'review' || step === 'adding') {
    const v = value ?? 0n;
    return (
      <ReviewPage
        onClose={onClose}
        onBack={step === 'adding' ? undefined : () => setStep('form')}
        locked={step === 'adding'}
        picture={<CoinOn logo={tokenLogo(asset.symbol)} badge={logo} size={52} on={p.bg} />}
        amount={tokens(v)}
        sub={`On ${net}, into your private balance`}
        problem={problem}
        denied={denied}
        action={<SlideToConfirm key={`${denied}-${problem ?? ''}`} label="Slide to add" working={step === 'adding' ? 'Adding privately' : undefined} onDone={() => void add()} />}>
        <OthersSee front={`${tokens(v)} from your account`} says="Your account and the amount. Not where it goes next." />
        <View>
          <Fact first label="Fee" value={fee > 0n ? `${tokens(fee)}, from what you add` : 'Free'} />
          <Fact label="Private balance gets" value={tokens(v - fee)} />
        </View>
      </ReviewPage>
    );
  }

  return (
    <AmountPage
      title="Add money"
      stepKey="form"
      onClose={onClose}
      typed={amount || '0'}
      onType={(n) => {
        setAmount(n === '0' ? '' : n);
        setProblem(null);
      }}
      places={placesFor(asset.decimals, asset.stable)}
      prefix={asset.stable ? '$' : ''}
      line={problem ?? (value && stop && relay ? stop : hidden ? 'Not private yet' : `${tokens(onAccount)} on your account`)}
      wrong={Boolean(problem || (value && stop && relay))}
      onMax={() => {
        setAmount(unitsInput(most, asset.decimals));
        setProblem(null);
      }}
      label="Review"
      ready={!stop}
      onNext={() => {
        setProblem(null);
        setStep('review');
      }}>
      <Picks>
        <Pick first picture={<CoinOn logo={tokenLogo(asset.symbol)} badge={logo} />} title={`${asset.symbol} on ${net}`} sub="On your account, not private yet" spoken={`${asset.symbol} on ${net}, not private yet`} />
      </Picks>
      {!relay ? (
        <Skeleton width="58%" height={13} radius={6} />
      ) : relay.fee !== null && relay.fee > 0n ? (
        <T size={13} tone="soft">{`Gloam’s fee: ${tokens(relay.fee)}, taken from what you add.`}</T>
      ) : null}
    </AmountPage>
  );
}
