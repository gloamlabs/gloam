/**
 * Bringing money over from another chain, with real money on (money/bridgeIn):
 * an amount, where it lands, a refund address when the chain isn't EVM, then a
 * one-time deposit address. The phone follows the order until it is in the
 * Gloam wallet, then hands over to adding it privately (OwnWalletAdd). The
 * order is kept on the phone, so closing the app never loses track of it.
 */
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { AmountPage } from '@/components/AmountPage';
import { Button } from '@/components/Button';
import { CopyLine } from '@/components/CopyLine';
import { FlatPage } from '@/components/EndPage';
import { Fact } from '@/components/Facts';
import { FreeInput } from '@/components/FreeInput';
import { Icon } from '@/components/Icon';
import { placesFor } from '@/components/Keypad';
import { NetworkPage } from '@/components/NetworkPage';
import { OnItsWay } from '@/components/OnItsWay';
import { PasteButton } from '@/components/PasteButton';
import { CoinOn, Pick, Picks } from '@/components/Picks';
import { Press } from '@/components/Press';
import { QRCard } from '@/components/QRCard';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { commas } from '@/data/amounts';
import { networkNamed } from '@/data/networks';
import { bridgeStages, followBridge, stopFollowingBridge } from '@/live/followBridge';
import {
  ADDRESS_NAME,
  addressRetired,
  amountProblem,
  arrivesIn,
  bridgeFees,
  bridgeSource,
  bridgeStatus,
  landFor,
  landsFrom,
  requestBridgeQuote,
  validSourceAddress,
  type BridgeLand,
  type BridgeQuote,
  type BridgeSource,
  type BridgeStage,
  type OpenBridge,
} from '@/money/bridgeIn';
import { useMoney } from '@/money/MoneyProvider';
import { dropBridge, keepBridge } from '@/money/openBridges';
import { feePercent } from '@/money/spend';
import { tokenLogo } from '@/money/tokenLogo';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

type Step = 'amount' | 'coin' | 'details' | 'lands' | 'address' | 'tracking';

const ETHEREUM = require('../../assets/chains/ethereum.png');

/** A coin's mark: its own logo, else Ether's for ETH, else the chain it is native to. */
const coinMark = (symbol: string, from: BridgeSource) => tokenLogo(symbol) ?? (symbol === 'ETH' ? ETHEREUM : from.logo);

/** "About" figures from the bridge, two places, cut down so nothing reads higher than it is. */
function two(v: string): string {
  const [whole, frac = ''] = v.split('.');
  const cut = frac.slice(0, 2).replace(/0+$/, '');
  return commas(cut ? `${whole}.${cut}` : whole);
}

/** Where orders are made and followed: gloam.trade, or a stand-in on the dev flow screen. */
export type BridgeApi = { quote: typeof requestBridgeQuote; status: typeof bridgeStatus };
const REAL: BridgeApi = { quote: requestBridgeQuote, status: bridgeStatus };

export function BridgeInFlow({
  from,
  lands,
  resume,
  onClose,
  onBack,
  onAddPrivately,
  api = REAL,
}: {
  api?: BridgeApi;
  from: BridgeSource;
  /** Where it should land, when that is already chosen. */
  lands?: BridgeLand;
  /** An order already on its way, picked up where it was left. */
  resume?: OpenBridge;
  onClose: () => void;
  onBack: () => void;
  onAddPrivately: (start: { chainId: number; token: string }) => void;
}) {
  const p = usePalette();
  const money = useMoney();
  const { startNetwork } = useSession();
  const [step, setStep] = useState<Step>(resume ? 'tracking' : 'amount');
  const [coinAt, setCoinAt] = useState(0);
  const [typed, setTyped] = useState('0');
  const [land, setLand] = useState<BridgeLand>(() => lands ?? landFor(startNetwork, from));
  const [refund, setRefund] = useState('');
  const [refundSet, setRefundSet] = useState(0);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [quote, setQuote] = useState<BridgeQuote | null>(null);
  const [order, setOrder] = useState<OpenBridge | null>(resume ?? null);
  const [copied, setCopied] = useState(false);

  const c = from.coins[coinAt];
  const wallet = money.depositAddress;
  const needsRefund = from.kind !== 'evm';
  const refundName = from.kind === 'evm' ? '' : ADDRESS_NAME[from.kind];

  const ask = async () => {
    if (asking) return;
    if (!wallet) {
      setProblem("Your Gloam wallet isn't open on this phone yet. Try again in a moment.");
      return;
    }
    if (needsRefund && !validSourceAddress(from.kind, refund.trim())) {
      setProblem(`That isn't a ${refundName} address. Check it and paste it again.`);
      return;
    }
    setProblem(null);
    setAsking(true);
    try {
      const q = await api.quote({ from, coin: c, amount: typed, land, wallet, refundTo: refund });
      const open: OpenBridge = {
        requestId: q.requestId,
        depositAddress: q.depositAddress,
        from: from.name,
        symbol: c.symbol,
        amount: q.send.amount,
        land: land.name,
        landChainId: land.chainId,
        landToken: land.token,
        receiveSymbol: q.receive.symbol,
        at: Date.now(),
        wallet,
      };
      // Kept before it shows: once the address is on screen, money can be on its way to it.
      // A stand-in (the flow check) keeps nothing, so it can't touch a real order's place.
      if (api === REAL) await keepBridge(open);
      setQuote(q);
      setOrder(open);
      setStep('address');
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setAsking(false);
    }
  };

  if (step === 'amount') {
    const why = amountProblem(c, typed);
    return (
      <AmountPage
        title={`From ${from.name}`}
        stepKey="bridge-amount"
        onClose={onClose}
        onBack={onBack}
        typed={typed}
        onType={(n) => {
          setTyped(n);
          setProblem(null);
        }}
        places={placesFor(c.decimals, c.stable)}
        prefix={c.stable ? '$' : ''}
        line={(typed !== '0' && why !== 'Enter an amount.' ? why : null) ?? problem ?? (c.stable ? '$1 to $25,000' : `In ${c.symbol}`)}
        wrong={Boolean(problem || (typed !== '0' && why && why !== 'Enter an amount.'))}
        ready={!why}
        onNext={() => {
          setProblem(null);
          setStep('details');
        }}>
        <Picks>
          <Pick
            first
            picture={<CoinOn logo={coinMark(c.symbol, from)} badge={from.logo} />}
            title={`${c.symbol} on ${from.name}`}
            sub={from.coins.length > 1 ? 'Tap to change the coin' : 'What you send'}
            spoken={`${c.symbol} on ${from.name}`}
            onPress={from.coins.length > 1 ? () => setStep('coin') : undefined}
          />
        </Picks>
      </AmountPage>
    );
  }

  if (step === 'coin') {
    return (
      <Tray page title={`From ${from.name}`} stepKey="bridge-coin" onClose={onClose} onBack={() => setStep('amount')}>
        <View style={{ paddingTop: 12 }}>
          {from.coins.map((x, i) => (
            <Pick
              key={x.symbol}
              first={i === 0}
              picture={<CoinOn logo={coinMark(x.symbol, from)} badge={from.logo} size={40} on={p.bg} />}
              title={x.symbol}
              sub={`On ${from.name}`}
              spoken={`${x.symbol} on ${from.name}`}
              chosen={i === coinAt}
              onPress={() => {
                if (i !== coinAt) {
                  setCoinAt(i);
                  setTyped('0');
                  setProblem(null);
                }
                setStep('amount');
              }}
            />
          ))}
        </View>
      </Tray>
    );
  }

  if (step === 'lands') {
    return (
      <NetworkPage
        title="Lands on"
        ask={'Where should\nit land?'}
        say="It arrives in your Gloam wallet there."
        stepKey="bridge-lands"
        groups={[{ rows: landsFrom(from).map((l) => ({ id: l.chainId, name: l.name, logo: networkNamed(l.name).logo, coin: l.symbol })) }]}
        value={land.chainId}
        onPick={(id) => {
          setLand(landsFrom(from).find((l) => l.chainId === id)!);
          setProblem(null);
          setStep('details');
        }}
        onClose={onClose}
        onBack={() => setStep('details')}
      />
    );
  }

  if (step === 'details') {
    const amountShown = c.stable ? `$${commas(typed)}` : `${commas(typed)} ${c.symbol}`;
    return (
      <Tray
        page
        title="Bring it over"
        stepKey="bridge-details"
        onClose={onClose}
        onBack={asking ? undefined : () => setStep('amount')}
        locked={asking}
        footer={
          <View style={{ gap: 12 }}>
            {problem ? (
              <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
                {problem}
              </T>
            ) : null}
            <Button label="Get the address" large busy={asking} onPress={() => void ask()} />
          </View>
        }>
        <View style={{ paddingTop: 18, gap: 14 }}>
          <View style={{ marginBottom: 8 }}>
            <CoinOn logo={coinMark(c.symbol, from)} badge={from.logo} size={52} on={p.bg} />
            <T size={46} weight="medium" tight tnum={false} adjustsFontSizeToFit numberOfLines={1} style={{ marginTop: 14, marginLeft: -2, letterSpacing: -1.2 }}>
              {amountShown}
            </T>
            <T size={14} tone="soft" style={{ marginTop: 4 }}>
              {`${c.symbol} from ${from.name}`}
            </T>
          </View>
          <Picks>
            <Pick
              first
              picture={<CoinOn logo={tokenLogo(land.symbol)} badge={networkNamed(land.name).logo} />}
              title={`Lands on ${land.name}`}
              sub={`As ${land.symbol}, in your Gloam wallet`}
              spoken={`Lands on ${land.name} as ${land.symbol}. Change where it lands`}
              onPress={asking ? undefined : () => setStep('lands')}
            />
          </Picks>
          {needsRefund ? (
            <View style={{ gap: 8 }}>
              <View style={{ height: 52, borderRadius: 16, backgroundColor: p.surface, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, gap: 10 }}>
                <FreeInput
                  key={refundSet}
                  text={refund}
                  editable={!asking}
                  onChangeText={(v) => {
                    setRefund(v);
                    setProblem(null);
                  }}
                  placeholder={`Your ${refundName} address`}
                  placeholderTextColor={p.textFaint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  spellCheck={false}
                  autoComplete="off"
                  returnKeyType="done"
                  onSubmitEditing={() => void ask()}
                  style={{ flex: 1, fontFamily: font.regular, fontSize: 16, color: p.text }}
                />
                {!refund && !asking ? (
                  <PasteButton
                    onText={(got) => {
                      setRefund(got.trim());
                      setRefundSet((n) => n + 1);
                      setProblem(null);
                    }}
                  />
                ) : null}
                {refund && !asking ? (
                  <Press
                    haptic="select"
                    hitSlop={8}
                    onPress={() => {
                      setRefund('');
                      setRefundSet((n) => n + 1);
                      setProblem(null);
                    }}
                    accessibilityLabel={`Clear the ${refundName} address`}
                    style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
                    <Icon name="close" size={14} color={p.textSoft} />
                  </Press>
                ) : null}
              </View>
              <T size={12} tone="faint" style={{ paddingHorizontal: 4 }}>
                {"If it can't come over, it goes back to this address."}
              </T>
            </View>
          ) : null}
          <T size={14} tone="soft">
            Once it lands, you add it privately.
          </T>
        </View>
      </Tray>
    );
  }

  if (step === 'address' && quote) {
    const sendShown = `${commas(quote.send.amount)} ${quote.send.symbol}`;
    const fees = bridgeFees(quote);
    const about = (n: number) => (n < 0.01 ? 'Under $0.01' : `About $${n.toFixed(2)}`);
    return (
      <Tray page title="Send it here" stepKey="bridge-address" onClose={onClose} footer={<Button label="I've sent it" large onPress={() => setStep('tracking')} />}>
        <T size={28} weight="medium" tight style={{ marginTop: 18 }}>
          {`Send exactly\n${sendShown}`}
        </T>
        <T size={14} tone="soft" style={{ marginTop: 6, marginBottom: 10 }}>
          {`Only ${quote.send.symbol} on ${from.name}, and this address is for this transfer only. Sending from an exchange works too.`}
        </T>
        <QRCard value={quote.depositAddress} share={0.22} label="The deposit address as a QR code" />
        <Press
          haptic="select"
          onPress={async () => {
            await Clipboard.setStringAsync(quote.depositAddress);
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
          accessibilityLabel="Copy the deposit address"
          style={{ marginTop: 14, flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14, borderRadius: 20, backgroundColor: p.surface }}>
          <T size={14} style={{ flex: 1 }}>
            {quote.depositAddress}
          </T>
          <T size={14} weight="medium">
            {copied ? 'Copied' : 'Copy'}
          </T>
        </Press>
        <View style={{ marginTop: 8 }}>
          <Fact first label="You get about" value={`${two(quote.receive.amount)} ${quote.receive.symbol}`} />
          <Fact label="At least" value={`${two(quote.receive.minimum)} ${quote.receive.symbol}`} />
          <Fact label="Bridge fee" value={about(fees.bridge)} />
          {fees.gloam ? <Fact label={`Gloam’s fee, ${feePercent(fees.gloam.bps)}`} value={about(fees.gloam.usd)} /> : null}
          <Fact label="Arrives" value={arrivesIn(quote)} />
        </View>
      </Tray>
    );
  }

  if (!order) return null;
  return <Tracking order={order} logo={from.logo} status={api.status} keep={api === REAL} onClose={onClose} onAddPrivately={onAddPrivately} />;
}

const STAGES = bridgeStages;

/** Follows the order with gloam.trade every 5 seconds, until it lands or comes back. */
function Tracking({
  order,
  logo,
  status,
  keep,
  onClose,
  onAddPrivately,
}: {
  order: OpenBridge;
  logo: number;
  status: BridgeApi['status'];
  keep: boolean;
  onClose: () => void;
  onAddPrivately: (start: { chainId: number; token: string }) => void;
}) {
  const p = usePalette();
  /** Null until gloam.trade has answered once: nothing is said about it before then. */
  const [stage, setStage] = useState<BridgeStage | null>(null);
  const [letGo, setLetGo] = useState<'ask' | 'done' | null>(null);
  const stages = STAGES(order);
  const at = stage === 'moving' ? 1 : stage === 'done' ? 3 : 0;
  const ended = stage === 'done';

  // The follow outlives this tray (followBridge), so closing it keeps the Lock Screen in step.
  useEffect(() => followBridge(order, status, keep, setStage), [order.requestId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (stage === 'failed' || stage === 'refunded') {
    return (
      <FlatPage
        stepKey="bridge-back"
        title={stage === 'refunded' ? 'Sent back' : "It didn't come over"}
        sub={
          stage === 'refunded'
            ? `The bridge couldn't bring it over, so it went back on ${order.from}.`
            : `The bridge couldn't bring it over. If ${order.from} took the money, it goes back to where it came from.`
        }
        onClose={onClose}
      />
    );
  }

  if (ended) {
    // Not private yet, so no glass: it is in the wallet, and adding it is the next step.
    return (
      <Tray
        page
        title="It's here"
        stepKey="bridge-arrived"
        onClose={onClose}
        footer={
          <View style={{ gap: 6 }}>
            <Button label="Add it privately" large onPress={() => onAddPrivately({ chainId: order.landChainId, token: order.landToken })} />
            <Button label="Later" kind="quiet" onPress={onClose} />
          </View>
        }>
        <View style={{ paddingTop: 18 }}>
          <CoinOn logo={tokenLogo(order.receiveSymbol)} badge={networkNamed(order.land).logo} size={52} on={p.bg} />
          <T size={28} weight="medium" tight announce style={{ marginTop: 16 }}>
            {"It's in your\nGloam wallet"}
          </T>
          <T size={14} tone="soft" style={{ marginTop: 6 }}>
            {`On ${order.land}, as ${order.receiveSymbol}. Add it privately so where it goes next stays hidden.`}
          </T>
        </View>
      </Tray>
    );
  }
  const what = `${commas(order.amount)} ${order.symbol}`;
  if (letGo === 'done') {
    return <FlatPage stepKey="bridge-cancelled" title="Cancelled" sub={`Nothing had arrived, and nothing was taken. Don't send to that address now. If you already did, it shows in Add money once it arrives.`} onClose={onClose} />;
  }
  if (stage === 'moving') {
    return (
      <Tray page title="On its way" stepKey="bridge-tracking" onClose={onClose} footer={<Button label="Keep it in the background" kind="secondary" large onPress={onClose} />}>
        <OnItsWay logo={logo} from={`${what} from ${order.from}`} stages={stages} at={at} since={order.at} />
      </Tray>
    );
  }
  // Nothing has reached the address, so there is nothing on its way and nothing to lose by letting go.
  if (stage === 'waiting' && letGo === 'ask') {
    return (
      <FlatPage
        stepKey="bridge-cancel"
        title={'Cancel this one?'}
        sub={`No ${order.symbol} has arrived, so there's nothing to give back. If you already sent it, keep waiting.`}
        onClose={onClose}
        footer={
          <View style={{ gap: 6 }}>
            <Button
              label="Cancel it"
              large
              onPress={() => {
                if (keep) {
                  void dropBridge(order.requestId).catch(() => {});
                  stopFollowingBridge();
                }
                setLetGo('done');
              }}
            />
            <Button label="Keep waiting" kind="quiet" onPress={() => setLetGo(null)} />
          </View>
        }
      />
    );
  }
  return (
    <Tray
      page
      title={stage ? 'Not here yet' : 'Checking'}
      stepKey="bridge-tracking"
      onClose={onClose}
      footer={
        <View style={{ gap: 6 }}>
          <Button label="Keep it in the background" kind="secondary" large onPress={onClose} />
          {stage ? <Button label="Cancel" kind="quiet" onPress={() => setLetGo('ask')} /> : null}
        </View>
      }>
      <OnItsWay logo={logo} from={`${what} from ${order.from}`} stages={stages} at={at}>
        <T size={13} tone="soft" style={{ marginTop: 20, marginBottom: 8 }}>
          {addressRetired(order)
            ? `Don't send to the address you were given: the bridge no longer takes money there. Cancel this one and start again. If you already sent it, it shows here if it arrives.`
            : `Send ${what} on ${order.from} to this address, if you haven't yet.`}
        </T>
        {addressRetired(order) ? null : <CopyLine text={order.depositAddress} spoken="Copy the deposit address" />}
      </OnItsWay>
    </Tray>
  );
}

/** The source an open order came from, so it can be picked up again. */
export const sourceOf = (o: OpenBridge) => bridgeSource(o.from);
