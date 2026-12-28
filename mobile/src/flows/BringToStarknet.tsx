/**
 * Moving dollars from the Gloam wallet into the private balance on Starknet:
 * pick the coin, an amount, one review and one slide. From there it carries on
 * by itself (money/chains/BringInProvider), and this page, or its row in
 * Activity, says how far it is. The rules are in money/chains/bringIn.
 */
import * as Haptics from 'expo-haptics';
import { useEffect, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { parseUnits, type Address } from 'viem';

import { AmountPage } from '@/components/AmountPage';
import { Button } from '@/components/Button';
import { EndPage, FlatPage } from '@/components/EndPage';
import { Fact } from '@/components/Facts';
import { HoldingRow } from '@/components/HoldingRow';
import { Icon } from '@/components/Icon';
import { placesFor, typedOf } from '@/components/Keypad';
import { SkeletonRows, Waiting } from '@/components/Loaders';
import { CheckedNotSent, NotConfirmed } from '@/components/NotConfirmed';
import { OnItsWay } from '@/components/OnItsWay';
import { OthersSee } from '@/components/OthersSee';
import { CoinOn, Pick, Picks } from '@/components/Picks';
import { ReviewPage } from '@/components/ReviewPage';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { MONEY_SEND_LIVE } from '@/data/flags';
import { networkNamed } from '@/data/networks';
import { ChainAddFlow } from '@/flows/ChainAddFlow';
import { FeeMissing, FeePage } from '@/flows/FeePage';
import { chains as engine } from '@/money/chains';
import { BRING_ENDS, bringFrom, bringSource, bringStage, bringStages, type BringIn } from '@/money/chains/bringIn';
import { useBringIns } from '@/money/chains/BringInProvider';
import type { BringEnd } from '@/money/chains/bringInFollow';
import { planBringIn, type BringPlan } from '@/money/chains/bringInSend';
import { useChains, type ChainAccount } from '@/money/chains/ChainsProvider';
import { unitsText } from '@/money/chains/rules';
import { commas } from '@/data/amounts';
import { ownFee, units, type FeeCheck, type WalletHolding } from '@/money/deposit';
import { notConfirmed } from '@/money/landing';
import { useMoney } from '@/money/MoneyProvider';
import { tokenLogo } from '@/money/tokenLogo';
import { readAllHoldings, useWalletFunds } from '@/money/walletFunds';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

const STARK = networkNamed('Starknet').logo;
const TEMPO = 4217;
const usdc = (v: bigint) => `${unitsText(v, 6, true)} USDC`;
/** A dollar fee as it is read: never "0.00". */
const feeText = (v: bigint) => (v === 0n ? 'Free' : v < 10_000n ? 'Under $0.01' : `$${unitsText(v, 6, true)}`);
const words = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0]!;

/** The holdings that have a way to Starknet. */
export const canGo = (list: readonly WalletHolding[]) => list.filter((h) => bringFrom(h.net.chainId, h.token.address) !== null);

export type BringStart = { chainId: number; token: string; typed?: string };
type Step = 'pick' | 'amount' | 'fee' | 'checking' | 'review' | 'sending' | 'checked' | 'unsure' | 'way';
type Relay = { on: boolean; fee: bigint | null; max: bigint | null };

/** Where the plan comes from: the network and gloam.trade, or a stand-in on the dev flow screen. */
export type BringApi = { plan: typeof planBringIn };
const REAL: BringApi = { plan: planBringIn };

export function BringToStarknet({
  account,
  start,
  onClose,
  onBack,
  onLands,
  api = REAL,
}: {
  account: ChainAccount;
  start?: BringStart;
  onClose: () => void;
  onBack: () => void;
  /** Back to choosing where it lands. */
  onLands?: () => void;
  api?: BringApi;
}) {
  const p = usePalette();
  const money = useMoney();
  const chains = useChains();
  const bring = useBringIns();
  const { prefs } = useSession();
  const [step, setStep] = useState<Step>('pick');
  const [list, setList] = useState<WalletHolding[] | null>(null);
  const [readError, setReadError] = useState(false);
  const [pick, setPick] = useState<WalletHolding | null>(null);
  const [typed, setTyped] = useState('0');
  const [relay, setRelay] = useState<Relay | null>(null);
  const [plan, setPlan] = useState<BringPlan | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [denied, setDenied] = useState(0);
  const [short, setShort] = useState<FeeCheck | null>(null);
  const [sent, setSent] = useState<string | null>(null);

  // Nothing pays this network fee but the wallet: with none of its coin at all, that is said before the checks.
  const watched = useWalletFunds(pick && step === 'amount' ? pick.net : null)?.fee ?? null;
  const missing = pick && watched && pick.net.chainId !== TEMPO && watched.have === 0n && watched.cost > 0n ? ownFee(pick.net, 0n, watched.cost) : null;

  const wallet = money.depositAddress;
  useEffect(() => {
    if (!wallet) return;
    let live = true;
    readAllHoldings(wallet).then(
      (all) => {
        if (!live) return;
        const sorted = canGo(all).sort((a, b) => a.net.name.localeCompare(b.net.name));
        setList(sorted);
        const h = start && sorted.find((x) => x.net.chainId === start.chainId && x.token.address.toLowerCase() === start.token.toLowerCase());
        if (h) {
          setPick(h);
          setTyped(start.typed ?? '0');
          setStep('amount');
        }
      },
      () => live && setReadError(true),
    );
    return () => {
      live = false;
    };
  }, [wallet, start]);

  useEffect(() => {
    let live = true;
    chains
      .act(account.id, () => engine.starknet.relay(account.id), false)
      .then((r) => live && setRelay({ on: r.on && r.funded, fee: r.fees.usdc == null ? null : BigInt(r.fees.usdc), max: r.maxAdd?.usdc == null ? null : BigInt(r.maxAdd.usdc) }))
      .catch(() => live && setRelay({ on: false, fee: null, max: null }));
    return () => {
      live = false;
    };
    // read once per page
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account.id]);

  const amount = (() => {
    try {
      return pick ? parseUnits(typed, pick.token.decimals) : 0n;
    } catch {
      return 0n;
    }
  })();

  // One plan per "Next", once the relay has said its fee.
  useEffect(() => {
    if (step !== 'checking' || !pick || !relay || !wallet) return;
    let live = true;
    const made =
      relay.on && relay.fee !== null
        ? api.plan({ net: pick.net, token: pick.token, typed: amount, wallet: wallet as Address, account: { id: account.id, address: account.address }, addFee: relay.fee, maxAdd: relay.max })
        : Promise.reject(new Error('Moving money to Starknet is paused for a moment. Try again shortly.'));
    made.then(
      (got) => {
        if (!live) return;
        setPlan(got);
        setProblem(got.simulation.ok ? null : `${got.net.name} says this wouldn't go through.`);
        setStep('review');
      },
      (e) => {
        if (!live) return;
        setProblem(words(e));
        setStep('amount');
      },
    );
    return () => {
      live = false;
    };
  }, [step, relay]); // eslint-disable-line react-hooks/exhaustive-deps

  const send = async () => {
    if (!plan) return;
    if (prefs.faceId && !(await confirmWithBiometrics('Confirm this move'))) {
      setDenied((d) => d + 1);
      return;
    }
    setProblem(null);
    setDenied(0);
    if (!MONEY_SEND_LIVE) return setStep('checked');
    if (!bring.start) return setProblem("Your wallet isn't open on this phone yet. Try again in a moment.");
    setStep('sending');
    try {
      const r = await bring.start(plan);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setSent(r.id);
      setStep('way');
    } catch (e) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      setProblem(words(e));
      setStep(notConfirmed(e) ? 'unsure' : 'review');
    }
  };

  if (step === 'way' && sent) return <BringOnItsWay id={sent} onClose={onClose} />;
  if (step === 'unsure') return <NotConfirmed text={problem} onClose={onClose} />;
  if (step === 'checked' && plan) return <CheckedNotSent text={`${plan.net.name} accepted it in a dry run. Sending is off in this build, so nothing left your wallet.`} onClose={onClose} />;

  if (step === 'pick') {
    return (
      <Tray page title="To Starknet" stepKey="pick" onClose={onClose} onBack={onBack}>
        <T size={28} weight="medium" tight style={{ marginTop: 18 }}>
          {'What should\ngo to Starknet?'}
        </T>
        <T size={14} tone="soft" style={{ marginTop: 6 }}>
          It leaves your Gloam wallet and becomes private there, as USDC.
        </T>
        {readError ? (
          <T size={14} tone="danger" announce style={{ marginTop: 22 }}>
            {"Couldn't read your wallet. Check your connection and try again."}
          </T>
        ) : !list ? (
          <View style={{ marginTop: 16 }}>
            <SkeletonRows count={3} />
          </View>
        ) : list.length === 0 ? (
          <T size={15} weight="medium" style={{ marginTop: 26 }}>
            Nothing in your Gloam wallet can go yet. It takes USDC on most networks, USDG on Robinhood Chain and USDT on BNB Chain.
          </T>
        ) : (
          <View style={{ marginTop: 12 }}>
            {list.map((h) => (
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
  const over = amount > pick.balance;
  const places = placesFor(pick.token.decimals, true);

  if (step === 'fee' && short) return <FeePage fee={short} onClose={onClose} onBack={() => setStep('amount')} onReady={() => setStep(amount > 0n && !over ? 'checking' : 'amount')} />;
  const toFee = (f: FeeCheck) => {
    setShort(f);
    setProblem(null);
    setStep('fee');
  };

  if ((step === 'review' || step === 'sending') && plan) {
    const sending = step === 'sending';
    const paid = `${units(plan.pay, plan.token.decimals)} ${plan.token.symbol}`;
    const lacks = plan.gas.missing;
    return (
      <ReviewPage
        onClose={onClose}
        onBack={() => setStep('amount')}
        locked={sending}
        picture={<CoinOn logo={tokenLogo(plan.token.symbol)} badge={STARK} size={52} on={p.bg} />}
        amount={paid}
        sub={`From ${plan.net.name} to your private balance on Starknet`}
        problem={problem}
        denied={denied}
        action={
          sending ? (
            <Waiting inline label={`Leaving ${plan.net.name}`} />
          ) : lacks ? (
            <Button label={`Add ${lacks.coin} for the fee`} large onPress={() => toFee(lacks)} />
          ) : plan.simulation.ok ? (
            <SlideToConfirm key={`${denied}-${problem ?? ''}`} label="Slide to move" onDone={() => void send()} />
          ) : (
            <Button label="Back" kind="secondary" large onPress={() => setStep('amount')} />
          )
        }>
        <OthersSee front={`${paid} from your wallet`} says="Your wallet, the amount and your Starknet account. Not where it goes next." />
        <View>
          <Fact first label="You get, private" value={usdc(plan.costs.lands)} />
          <Fact label="Gloam fee" value={feeText(plan.costs.gloam)} />
          <Fact label="Bridge fee" value={feeText(plan.bridge + plan.costs.transfer)} />
          <Fact
            label="Network fee"
            value={plan.net.chainId === TEMPO ? 'Paid in a USD stablecoin' : lacks ? `Not enough ${lacks.coin}` : plan.gas.cost !== null ? `Up to ${units(plan.gas.cost, 18)} ${plan.gas.coin}` : 'Set by the network'}
            tone={lacks ? 'danger' : undefined}
          />
          <Fact label="Takes" value="A minute or two" />
        </View>
      </ReviewPage>
    );
  }

  const checking = step === 'checking';
  return (
    <AmountPage
      title="To Starknet"
      onClose={onClose}
      onBack={() => (onLands ? onLands() : setStep('pick'))}
      locked={checking}
      typed={typed}
      onType={(n) => {
        setTyped(n);
        setProblem(null);
      }}
      places={places}
      line={over ? 'More than your wallet holds' : (problem ?? `${units(pick.balance, pick.token.decimals)} ${pick.token.symbol} to move`)}
      wrong={over || Boolean(problem)}
      onMax={() => setTyped(typedOf(pick.balance, pick.token.decimals, places))}
      label={missing ? `Add ${missing.coin} for the fee` : 'Next'}
      ready={missing !== null || (amount > 0n && !over)}
      waiting={checking ? <Waiting inline label={`Checking with ${pick.net.name}`} /> : undefined}
      onNext={() => {
        if (missing) return toFee(missing);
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
          onPress={checking ? undefined : () => setStep('pick')}
        />
        <Pick picture={<CoinOn logo={STARK} />} title="Lands on Starknet" sub="As USDC, private" spoken="Lands on Starknet as USDC, private" onPress={onLands && !checking ? onLands : undefined} />
      </Picks>
      {missing ? <FeeMissing fee={missing} onPress={() => toFee(missing)} /> : null}
    </AmountPage>
  );
}

/** One on its way, or how it ended: from the slide, from Add money, or from its row in Activity. */
export function BringOnItsWay({ id, onClose }: { id: string; onClose: () => void }) {
  const bring = useBringIns();
  const chains = useChains();
  const { hidden } = useSession();
  const [adding, setAdding] = useState(false);
  const over = bring.ended[id];
  const r: BringIn | undefined = bring.list.find((x) => x.id === id) ?? over?.r;
  const end: BringEnd | undefined = over?.end ?? r?.end;
  // How it ended is said on this page, so its row has done its job once this closes.
  const { seen } = bring;
  const told = end !== undefined;
  useEffect(() => {
    if (told) return () => seen(id);
  }, [told, seen, id]);

  if (!r) return <FlatPage title="It's done" sub="Your balance on Starknet has it." onClose={onClose} />;
  const from = bringSource(r).name;
  const account = chains.accounts.find((a) => a.id === r.account);
  if (adding && account) return <ChainAddFlow account={account} onClose={onClose} />;

  if (end?.state === 'private') {
    return <EndPage landed front={<CoinOn logo={tokenLogo('USDC')} badge={STARK} size={92} />} big title={hidden ? '••••' : usdc(end.got)} sub="Private now, in your balance on Starknet" onClose={onClose} />;
  }
  if (end?.state === 'public') {
    return (
      <FlatPage
        title={"It arrived, and\nisn't private yet"}
        sub={`It is on your Starknet account. ${end.why}`}
        onClose={onClose}
        footer={
          account && (account.waiting?.usdc ?? 0n) > 0n ? (
            <View style={{ gap: 6 }}>
              <Button label="Make it private" large onPress={() => setAdding(true)} />
              <Button label="Later" kind="quiet" onPress={onClose} />
            </View>
          ) : undefined
        }
      />
    );
  }
  if (end) return <FlatPage title={BRING_ENDS[end.state]} sub={end.why} onClose={onClose} />;

  const stuck = bring.stuck[r.id];
  const dearer = stuck?.fee;
  let note: ReactNode;
  if (dearer !== undefined) {
    note = (
      <View style={{ marginTop: 18, gap: 14 }}>
        <T size={14} announce>{`Gloam's fee to bring it in is now ${feeText(dearer)}. It was ${feeText(BigInt(r.fee))} when you sent it.`}</T>
        <Button label="Carry on" onPress={() => bring.agree(r.id, dearer)} />
      </View>
    );
  } else {
    note = (
      <T size={13} tone="soft" announce={Boolean(stuck)} style={{ marginTop: 18 }}>
        {stuck?.why ?? 'You can close this. It carries on while Gloam is open.'}
      </T>
    );
  }
  return (
    <Tray page title="On its way" stepKey="bring-way" onClose={onClose} footer={<Button label="Keep it in the background" kind="secondary" large onPress={onClose} />}>
      <OnItsWay logo={networkNamed(from).logo} from={`${hidden ? '••••' : commas(r.paid)} ${r.symbol} from ${from}`} stages={bringStages(from)} at={bringStage(r)} since={r.at} />
      {note}
    </Tray>
  );
}
