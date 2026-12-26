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
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { Linking, TextInput, View } from 'react-native';

import { Button } from '@/components/Button';
import { Skeleton } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { Seal } from '@/components/Sealing';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { networkNamed } from '@/data/networks';
import { BIO_NAME } from '@/data/platform';
import { chains as engine } from '@/money/chains';
import { CHAIN_ASSETS, CHAIN_NETWORK, type ChainAsset } from '@/money/chains/assets';
import { useChains, type ChainAccount } from '@/money/chains/ChainsProvider';
import { parseUnits, unitsInput, unitsText } from '@/money/chains/rules';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

type Step = 'form' | 'review' | 'adding' | 'checked' | 'done' | 'unsure';
type Relay = { on: boolean; funded: boolean; fee: bigint | null; max: bigint | null };

export function ChainAddFlow({ account, onClose }: { account: ChainAccount; onClose: () => void }) {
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
      <Tray bare stepKey="done" onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 12 }}>
          <Seal done size={76} />
          <T size={14} tone="soft">
            Added privately
          </T>
          <T size={36} weight="medium">
            {hidden ? '••••' : tokens(done.got)}
          </T>
          <T size={14} tone="soft" style={{ textAlign: 'center', paddingHorizontal: 12 }}>
            {`In your private balance on ${net} now.`}
          </T>
        </View>
        <View style={{ marginTop: 20, gap: 10 }}>
          {done.explorer ? <Button label="View on the explorer" kind="secondary" icon="external" onPress={() => void Linking.openURL(done.explorer!)} /> : null}
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  if (step === 'checked' || step === 'unsure') {
    return (
      <Tray bare stepKey={step} onClose={onClose}>
        <View style={{ alignItems: 'center', paddingTop: 18, gap: 10 }}>
          <T size={20} weight="bold">
            {step === 'checked' ? 'Not added' : 'Not confirmed yet'}
          </T>
          <T size={14} tone="soft" announce style={{ textAlign: 'center', paddingHorizontal: 12 }}>
            {step === 'checked' ? 'Sending is off in this build, so the money stays on your account.' : (problem ?? 'It may still go through. Check the balance before adding again.')}
          </T>
        </View>
        <View style={{ marginTop: 20 }}>
          <Button label="Done" onPress={onClose} />
        </View>
      </Tray>
    );
  }

  if (step === 'review' || step === 'adding') {
    const v = value ?? 0n;
    return (
      <Tray title="Review" stepKey="review" onClose={onClose} onBack={step === 'adding' ? undefined : () => setStep('form')} locked={step === 'adding'}>
        <View style={{ paddingTop: 22, alignItems: 'center' }}>
          <T size={36} weight="medium">
            {tokens(v)}
          </T>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8 }}>
            <Image source={logo} style={{ width: 20, height: 20, borderRadius: 10 }} />
            <T size={16} tone="soft">
              into your private balance
            </T>
          </View>
        </View>
        <View style={{ marginTop: 22, borderRadius: 20, backgroundColor: p.surface, paddingHorizontal: 16 }}>
          <Line label="Network" value={net} />
          <Line label="Fee" value={fee > 0n ? `${tokens(fee)}, from what you add` : 'Free'} />
          <Line label="Private balance gets" value={tokens(v - fee)} last />
        </View>
        <T size={13} tone="soft" style={{ textAlign: 'center', marginVertical: 16, paddingHorizontal: 12 }}>
          Adding shows your account and the amount on chain. Where it goes after is private.
        </T>
        {problem ? (
          <T size={14} tone="danger" announce style={{ textAlign: 'center', marginBottom: 10 }}>
            {problem}
          </T>
        ) : denied > 0 ? (
          <T size={14} tone="danger" announce key={denied} style={{ textAlign: 'center', marginBottom: 10 }}>
            {`Not confirmed with ${BIO_NAME}. Slide again to try.`}
          </T>
        ) : null}
        <SlideToConfirm key={`${denied}-${problem ?? ''}`} label="Slide to add privately" working={step === 'adding' ? 'Adding privately' : undefined} onDone={() => void add()} />
      </Tray>
    );
  }

  return (
    <Tray title="Add privately" stepKey="form" onClose={onClose}>
      <View style={{ paddingTop: 6, gap: 16 }}>
        <T size={14} tone="soft">
          {`Move ${asset.symbol} that sits on your ${net} account into your private balance.`}
        </T>
        <View style={{ alignItems: 'center', paddingVertical: 6 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
            <TextInput
              maxFontSizeMultiplier={1.2}
              value={amount}
              onChangeText={(v) => {
                setAmount(v.replace(',', '.'));
                setProblem(null);
              }}
              placeholder="0"
              placeholderTextColor={p.textFaint}
              keyboardType="decimal-pad"
              autoFocus
              accessibilityLabel={`Amount in ${asset.symbol}`}
              style={{ fontFamily: font.medium, fontSize: 36, color: p.text, minWidth: 40, textAlign: 'center' }}
            />
            <T size={20} tone="soft">
              {asset.symbol}
            </T>
          </View>
          <Press
            haptic="select"
            onPress={() => {
              setAmount(unitsInput(most, asset.decimals));
              setProblem(null);
            }}
            accessibilityRole="button"
            accessibilityLabel="Use the most you can add"
            style={{ marginTop: 6, paddingHorizontal: 12, paddingVertical: 6 }}>
            <T size={13} tone="soft">
              {hidden ? '•••• ' : `${tokens(onAccount)} on your account · `}
              <T size={13} weight="medium">
                Max
              </T>
            </T>
          </Press>
        </View>
        {!relay ? (
          <Skeleton width="58%" height={13} radius={6} />
        ) : relay.fee !== null && relay.fee > 0n ? (
          <T size={13} tone="faint">{`Gloam’s fee: ${tokens(relay.fee)}, taken from what you add.`}</T>
        ) : null}
        {problem ? (
          <T size={14} tone="danger" announce>
            {problem}
          </T>
        ) : null}
        <Button
          label="Review"
          onPress={() => {
            if (stop) return setProblem(stop);
            setProblem(null);
            setStep('review');
          }}
        />
      </View>
    </Tray>
  );
}

function Line({ label, value, last }: { label: string; value: string; last?: boolean }) {
  const p = usePalette();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12, paddingVertical: 14, borderBottomWidth: last ? 0 : 1, borderBottomColor: p.line }}>
      <T size={14} tone="soft">
        {label}
      </T>
      <T size={14} style={{ flexShrink: 1, textAlign: 'right' }}>
        {value}
      </T>
    </View>
  );
}
