/**
 * Adding money privately from the Gloam wallet, with real money on: pick what
 * the wallet holds, an amount, then the phone checks everything with the network
 * (the note and its proof are made on the phone, the approval and deposit are
 * simulated) before showing what it will cost. Sending happens only with
 * MONEY_SEND_LIVE on; otherwise the flow ends saying it checked out and nothing
 * left the wallet.
 *
 * Deposits go into the new vaults, which take a post-quantum proof: the phone
 * makes it (money/pq), and a native coin keeps back what the deposit's own gas
 * needs at the gas price read now (deposit nativeGasReserve).
 */
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { parseUnits } from 'viem';

import { Button } from '@/components/Button';
import { AmountPage } from '@/components/AmountPage';
import { EndPage } from '@/components/EndPage';
import { Fact } from '@/components/Facts';
import { HoldingRow } from '@/components/HoldingRow';
import { Icon } from '@/components/Icon';
import { placesFor, typedOf } from '@/components/Keypad';
import { SkeletonRows, Waiting } from '@/components/Loaders';
import { NetworkPage } from '@/components/NetworkPage';
import { OthersSee } from '@/components/OthersSee';
import { CoinOn, Pick, Picks } from '@/components/Picks';
import { ReviewPage } from '@/components/ReviewPage';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { CheckedNotSent, NotConfirmed } from '@/components/NotConfirmed';
import { Tray } from '@/components/Tray';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { networkNamed } from '@/data/networks';
import type { BringStart } from '@/flows/BringToStarknet';
import { FeeMissing, FeePage } from '@/flows/FeePage';
import { bringFrom } from '@/money/chains/bringIn';
import { feeFor, units, type DepositPlan, type FeeCheck, type WalletHolding } from '@/money/deposit';
import { notConfirmed } from '@/money/landing';
import { useMoney } from '@/money/MoneyProvider';
import { tokenLogo } from '@/money/tokenLogo';
import { readAllHoldings, useWalletFunds } from '@/money/walletFunds';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

type Step = 'pick' | 'amount' | 'lands' | 'fee' | 'checking' | 'review' | 'sending' | 'done' | 'checked' | 'unsure';

/** Decimals a holding can be typed to: cents for the network's stablecoins, more for a coin like ETH. */
function placesOf(h: WalletHolding): number {
  return placesFor(h.token.decimals, h.net.stables.some((s) => s.address.toLowerCase() === h.token.address.toLowerCase()));
}


export function OwnWalletAdd({ onClose, onBack, start, onStarknet }: { onClose: () => void; onBack: () => void; start?: BringStart; /** There is a private account on Starknet: what can go there may land there instead. */ onStarknet?: (from: BringStart) => void }) {
  const p = usePalette();
  const money = useMoney();
  const { prefs } = useSession();
  const [step, setStep] = useState<Step>('pick');
  const [list, setList] = useState<WalletHolding[] | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [pick, setPick] = useState<WalletHolding | null>(null);
  const [typed, setTyped] = useState('0');
  const [plan, setPlan] = useState<DepositPlan | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [denied, setDenied] = useState(0);
  const { planAdd, sendAdd } = money;
  // Whether the wallet can pay the network's own fee, known before a proof is made for nothing.
  // The coin that pays it needs no line of its own: what an add of it keeps back is the fee (reserve).
  const watched = useWalletFunds(pick && !pick.token.native && step === 'amount' ? pick.net : null)?.fee ?? null;
  const missing = watched?.missing ? watched : null;
  const [short, setShort] = useState<FeeCheck | null>(null);
  const toFee = (fee: FeeCheck) => {
    setShort(fee);
    setProblem(null);
    setStep('fee');
  };

  // What the wallet holds, read once when the flow opens.
  useEffect(() => {
    if (!money.depositAddress) return;
    let live = true;
    readAllHoldings(money.depositAddress).then(
      (l) => {
        if (!live) return;
        const sorted = l.sort((a, b) => a.net.name.localeCompare(b.net.name));
        setList(sorted);
        // After a bridge lands: open on the coin it landed as, with all of it typed in.
        const h = start && sorted.find((x) => x.net.chainId === start.chainId && x.token.address.toLowerCase() === start.token.toLowerCase());
        if (h) {
          setPick(h);
          setTyped(start.typed ?? typedOf(h.balance, h.token.decimals, placesOf(h)));
          setStep('amount');
        }
      },
      (e) => live && setReadError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      live = false;
    };
  }, [money.depositAddress, start]);

  // Both functions are rebuilt on every balance refresh (the Face ID prompt alone causes one), so the
  // effects below follow whether they exist, not which copy: a deposit goes out once per slide.
  const canPlan = Boolean(planAdd);
  const canSend = Boolean(sendAdd);

  // Planning makes the note and its proof and simulates the calls: it runs once per "Next".
  useEffect(() => {
    if (step !== 'checking' || !pick || !planAdd) return;
    let live = true;
    const amount = parseUnits(typed, pick.token.decimals);
    planAdd(pick.net.chainId, pick.token.symbol, amount).then(
      (made) => {
        if (!live) return;
        setPlan(made);
        setProblem(made.simulation.ok ? null : (made.simulation.detail ?? 'The network says this deposit would fail.'));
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
  }, [step, canPlan]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (step !== 'sending' || !plan || !sendAdd) return;
    let live = true;
    sendAdd(plan).then(
      () => {
        if (!live) return;
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        setStep('done');
      },
      (e) => {
        if (!live) return;
        setProblem(e instanceof Error ? e.message : String(e));
        setStep(notConfirmed(e) ? 'unsure' : 'review');
      },
    );
    return () => {
      live = false;
    };
  }, [step, canSend]); // eslint-disable-line react-hooks/exhaustive-deps

  if (step === 'unsure') return <NotConfirmed text={problem} onClose={onClose} />;

  if (step === 'pick') {
    return (
      <Tray page title="Your Gloam wallet" stepKey="pick" onClose={onClose} onBack={onBack}>
        <T size={28} weight="medium" tight style={{ marginTop: 18 }}>
          {'Make it private'}
        </T>
        <T size={14} tone="soft" style={{ marginTop: 6 }}>
          What sits in your Gloam wallet can be seen by anyone. Pick what to add to your private balance.
        </T>
        {!list && !readError ? (
          <View style={{ marginTop: 16 }}>
            <SkeletonRows count={3} />
          </View>
        ) : readError ? (
          <T size={14} tone="danger" announce style={{ marginTop: 22 }}>
            {"Couldn't read your wallet. Check your connection and try again."}
          </T>
        ) : list!.length === 0 ? (
          <T size={15} weight="medium" style={{ marginTop: 26 }}>
            Nothing here yet. Send USDC or another listed coin to your Gloam wallet first.
          </T>
        ) : (
          <View style={{ marginTop: 12 }}>
            {list!.map((h) => (
              <HoldingRow
                key={`${h.net.chainId}:${h.token.address}`}
                logo={tokenLogo(h.token.symbol)}
                badge={networkNamed(h.net.name).logo}
                name={h.token.symbol}
                sub={`On ${h.net.name}`}
                spoken={units(h.balance, h.token.decimals)}
                right={
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <T size={15} weight="medium">
                      {units(h.balance, h.token.decimals)}
                    </T>
                    <Icon name="chevron" size={16} color={p.textSoft} />
                  </View>
                }
                onPress={() => {
                  setPick(h);
                  setTyped('0');
                  setProblem(null);
                  setStep('amount');
                }}
              />
            ))}
          </View>
        )}
      </Tray>
    );
  }

  if (!pick) return null;
  const amount = (() => {
    try {
      return parseUnits(typed, pick.token.decimals);
    } catch {
      return 0n;
    }
  })();
  const spendable = pick.balance > pick.reserve ? pick.balance - pick.reserve : 0n;
  const over = amount > spendable;
  const places = placesOf(pick);
  const canLand = Boolean(onStarknet) && bringFrom(pick.net.chainId, pick.token.address) !== null;

  if (step === 'lands' && onStarknet) {
    const here = pick.net.name;
    return (
      <NetworkPage
        title="Lands on"
        ask={'Where should\nit be private?'}
        stepKey="own-lands"
        groups={[
          { label: 'Stays there, no bridge', rows: [{ id: here, name: here, logo: networkNamed(here).logo, coin: pick.token.symbol }] },
          { label: 'Brought over for you', rows: [{ id: 'Starknet', name: 'Starknet', logo: networkNamed('Starknet').logo, coin: 'USDC' }] },
        ]}
        value={here}
        onPick={(name) => (name === here ? setStep('amount') : onStarknet({ chainId: pick.net.chainId, token: pick.token.address, typed }))}
        onClose={onClose}
        onBack={() => setStep('amount')}
      />
    );
  }

  if (step === 'amount' || step === 'checking') {
    return (
      <AmountPage
        title="Add money"
        onClose={onClose}
        onBack={() => setStep('pick')}
        locked={step === 'checking'}
        typed={typed}
        onType={(n) => {
          setTyped(n);
          setProblem(null);
        }}
        places={places}
        prefix={places === 2 ? '$' : ''}
        line={over ? 'More than your wallet holds' : (problem ?? `${units(spendable, pick.token.decimals)} ${pick.token.symbol} to add`)}
        wrong={over || Boolean(problem)}
        onMax={() => setTyped(typedOf(spendable, pick.token.decimals, places))}
        label={missing ? `Add ${missing.coin} for the fee` : 'Next'}
        ready={missing !== null || (amount > 0n && !over)}
        waiting={step === 'checking' ? <Waiting inline label={`Checking with ${pick.net.name}`} /> : undefined}
        onNext={() => {
          if (missing) return toFee(missing);
          if (!planAdd) {
            setProblem("Adding needs your private balance, and it isn't open on this phone yet.");
            return;
          }
          setProblem(null);
          setStep('checking');
        }}>
        <Picks>
          <Pick
            first
            picture={<CoinOn logo={tokenLogo(pick.token.symbol)} badge={networkNamed(pick.net.name).logo} />}
            title={`${pick.token.symbol} on ${pick.net.name}`}
            sub="From your Gloam wallet"
            spoken={`${pick.token.symbol} on ${pick.net.name}, from your Gloam wallet`}
            onPress={step === 'checking' ? undefined : () => setStep('pick')}
          />
          {canLand ? (
            <Pick
              picture={<CoinOn logo={networkNamed(pick.net.name).logo} />}
              title={`Lands on ${pick.net.name}`}
              sub="Stays there, private"
              spoken={`Lands on ${pick.net.name}. Change where it lands`}
              onPress={
                step === 'checking'
                  ? undefined
                  : () => {
                      setProblem(null);
                      setStep('lands');
                    }
              }
            />
          ) : null}
        </Picks>
        {missing ? <FeeMissing fee={missing} onPress={() => toFee(missing)} /> : null}
      </AmountPage>
    );
  }

  if (step === 'fee' && short) {
    // Paid for: on to the checks when an amount is typed, else back to typing one.
    return <FeePage fee={short} onClose={onClose} onBack={() => setStep('amount')} onReady={() => setStep(amount > 0n && !over && planAdd ? 'checking' : 'amount')} />;
  }

  if ((step === 'review' || step === 'sending') && plan) {
    const r = plan.fee.route;
    const noGas = r.kind === 'none' && r.why === 'no-gas';
    const fee =
      r.kind === 'stablecoin'
        ? 'Paid in a USD stablecoin'
        : r.kind === 'sponsored'
          ? 'Covered by Gloam'
          : r.kind === 'none'
            ? `No ${plan.fee.coin} to pay it`
            : plan.fee.cost !== null
              ? `Up to ${units(plan.fee.cost, 18)} ${plan.fee.coin}`
              : 'Set by the network';
    const approvals = plan.calls.filter((c) => c.kind === 'approve').length;
    return (
      <ReviewPage
        onClose={onClose}
        onBack={() => setStep('amount')}
        locked={step === 'sending'}
        picture={<CoinOn logo={tokenLogo(plan.token.symbol)} badge={networkNamed(plan.net.name).logo} size={52} on={p.bg} />}
        amount={`${units(plan.amountWei, plan.token.decimals)} ${plan.token.symbol}`}
        sub={`On ${plan.net.name}, into your private balance`}
        problem={problem}
        denied={denied}
        action={
          step === 'sending' ? (
            <Waiting inline label="Making it private" />
          ) : plan.simulation.ok && r.kind !== 'none' ? (
            <SlideToConfirm
              key={denied}
              label="Slide to add"
              onDone={async () => {
                if (prefs.faceId && !(await confirmWithBiometrics('Confirm this deposit'))) {
                  setDenied((d) => d + 1);
                  return;
                }
                setProblem(null);
                setStep(MONEY_SEND_LIVE ? 'sending' : 'checked');
              }}
            />
          ) : noGas ? (
            <Button label={`Add ${plan.fee.coin} for the fee`} large onPress={() => toFee(feeFor(plan.net, plan.reads.gasBalance ?? 0n, plan.fee.cost ?? 0n))} />
          ) : (
            <Button label="Back" kind="secondary" large onPress={() => setStep('amount')} />
          )
        }>
        <OthersSee front={`${units(plan.amountWei, plan.token.decimals)} ${plan.token.symbol} from your wallet`} says="Your wallet and the amount. Not where it goes next." />
        <View>
          <Fact first label="Gloam fee" value="Free" />
          <Fact label="Network fee" value={fee} tone={r.kind === 'none' ? 'danger' : undefined} />
          <Fact label="Steps" value={approvals ? `${approvals === 2 ? 'Two approvals' : 'An approval'}, then the deposit` : 'One deposit'} />
          <Fact label="Checked" value={plan.simulation.ok ? `Goes through on ${plan.net.name}` : 'Would fail'} tone={plan.simulation.ok ? undefined : 'danger'} />
        </View>
      </ReviewPage>
    );
  }

  if (step === 'checked' && plan) {
    return (
      <CheckedNotSent text={`The proof was made on this phone and ${plan.net.name} accepted the deposit in a dry run. Sending is off in this build, so nothing left your wallet.`} onClose={onClose} />
    );
  }

  if (step === 'done' && plan) {
    return (
      <EndPage
        front={<CoinOn logo={tokenLogo(plan.token.symbol)} size={92} />}
        big
        title={`${units(plan.amountWei, plan.token.decimals)} ${plan.token.symbol}`}
        sub="Private now, and ready to spend"
        onClose={onClose}
      />
    );
  }

  return null;
}
