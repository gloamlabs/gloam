import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { CoinStack } from '@/components/Coins';
import type { Coin } from '@/data/mock';
import { EndPage } from '@/components/EndPage';
import { Fact } from '@/components/Facts';
import type { IconName } from '@/components/Icon';
import { OnItsWay } from '@/components/OnItsWay';
import { Pick, PickIcon } from '@/components/Picks';
import { QRCard } from '@/components/QRCard';
import { NETWORKS } from '@/data/networks';
import { OPEN_CHAINS, chainNamed } from '@/money/chains/assets';
import { STABLES_ONLY } from '@/data/flags';
import { MONEY_LIVE, PREVIEW_MONEY } from '@/data/mode';
import { BridgeInFlow } from '@/flows/BridgeIn';
import { BRIDGE_SOURCES, bridgeSource, OPEN_BRIDGE_KEY, openFor, type OpenBridge } from '@/money/bridgeIn';
import { useMoney } from '@/money/MoneyProvider';
import { MONEY_NETWORKS } from '@/money/config';
import { load } from '@/storage';
import { useDepositAddress } from '@/money/addresses';
import { OwnWalletAdd } from '@/flows/OwnWalletAdd';
import { notifyArrived } from '@/notify';
import { useSession } from '@/session';
import { useActivity } from '@/activity';
import { PreviewNotice } from '@/components/PreviewNotice';
import { endArriving, startArriving, updateArriving } from '@/live/arriving';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { usePalette } from '@/theme';

type Step = 'choose' | 'own' | 'wallet' | 'exchange' | 'network' | 'chain' | 'bridge' | 'tracking';
type Chain = { name: string; logo: number; asset: string };

/** Every network Gloam is open on (Stellar only once it is). */
const HOME: Chain[] = NETWORKS.filter((n) => {
  const chain = chainNamed(n.name);
  return !chain || OPEN_CHAINS.includes(chain);
});

/** Chains Gloam doesn't live on. Money from these is bridged in, then made private. */
const AWAY_ALL: Chain[] = [
  { name: 'Arbitrum', logo: require('../../assets/chains/arbitrum.png'), asset: 'USDC' },
  { name: 'Optimism', logo: require('../../assets/chains/optimism.png'), asset: 'USDC' },
  { name: 'Polygon', logo: require('../../assets/chains/polygon.png'), asset: 'USDC' },
  { name: 'Avalanche', logo: require('../../assets/chains/avalanche.png'), asset: 'USDC' },
  { name: 'Bitcoin', logo: require('../../assets/chains/bitcoin.png'), asset: 'BTC' },
  { name: 'Tron', logo: require('../../assets/chains/tron.png'), asset: 'USDT' },
  { name: 'Zcash', logo: require('../../assets/chains/zcash.png'), asset: 'ZEC' },
  { name: 'Unichain', logo: require('../../assets/chains/unichain.png'), asset: 'USDC' },
  { name: 'Linea', logo: require('../../assets/chains/linea.png'), asset: 'USDC' },
  { name: 'World Chain', logo: require('../../assets/chains/world.png'), asset: 'USDC' },
  { name: 'HyperEVM', logo: require('../../assets/chains/hyperliquid.png'), asset: 'USDC' },
  { name: 'Monad', logo: require('../../assets/chains/monad.png'), asset: 'USDC' },
];
/** Stablecoins only unless the build says otherwise (data/flags STABLES_ONLY). */
const AWAY: Chain[] = STABLES_ONLY ? AWAY_ALL.filter((c) => c.asset === 'USDC' || c.asset === 'USDT') : AWAY_ALL;

/** With real money: the chains a deposit address can come from (money/bridgeIn), Solana included. */
const AWAY_LIVE: Chain[] = BRIDGE_SOURCES.map((s) => ({ name: s.name, logo: s.logo, asset: s.coins[0].symbol }));
/** Real money, real addresses: never in a build that only signs in for real. */
const BRIDGE_LIVE = MONEY_LIVE && !PREVIEW_MONEY;
/** A network the app lists but whose money comes over to a Gloam network first (Solana). */
const bridgedIn = (name: string) => BRIDGE_LIVE && !MONEY_NETWORKS.some((n) => n.name === name) && bridgeSource(name) !== null;

const DEPOSIT = '0x7a3f9c2b18e4d5a6f0b3c9e1d2a4b6c8e0f1c21e';
/** Solana takes its own kind of address, never a 0x one. */
const DEPOSIT_SOLANA = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

export function AddFlow({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState<Step>('choose');
  const { startNetwork } = useSession();
  // Starts on the network Home is on, else your default.
  const [home, setHome] = useState(() => Math.max(0, HOME.findIndex((n) => n.name === startNetwork)));
  const [away, setAway] = useState(0);
  const [from, setFrom] = useState<'wallet' | 'exchange'>('wallet');
  /** Where the tracked deposit comes from: a Gloam network directly, or another chain bridged in. */
  const [direct, setDirect] = useState(false);
  const away$ = BRIDGE_LIVE ? AWAY_LIVE : AWAY;
  /** A bridge order still on its way, kept on the phone (money/bridgeIn). */
  const [open, setOpen] = useState<OpenBridge | null>(null);
  const [resume, setResume] = useState<OpenBridge | null>(null);
  /** What "Add it privately" opens on after a bridge lands. */
  const [ownStart, setOwnStart] = useState<{ chainId: number; token: string } | undefined>(undefined);
  const wallet = useMoney().depositAddress;
  useEffect(() => {
    if (!BRIDGE_LIVE || !wallet) return;
    let live = true;
    load<OpenBridge>(OPEN_BRIDGE_KEY).then((o) => {
      if (live && openFor(o, wallet) && bridgeSource(o.from)) setOpen(o);
    });
    return () => {
      live = false;
    };
  }, [wallet]);
  const toBridge = (name: string) => {
    setAway(Math.max(0, away$.findIndex((c) => c.name === name)));
    setResume(null);
    setStep('bridge');
  };

  if (step === 'choose') {
    return (
      <Tray
        page
        title="Add money"
        stepKey="choose"
        onClose={onClose}
        footer={
          <T size={13} tone="soft">
            This first step is public. After it, your money is private.
          </T>
        }>
        <T size={28} weight="medium" tight style={{ marginTop: 18 }}>
          {'Where is it\ncoming from?'}
        </T>
        <View style={{ marginTop: 18 }}>
          {/* With real money: what already sits in the Gloam wallet is made private from here. */}
          {open ? (
            <Option
              icon="clock"
              title={`On its way from ${open.from}`}
              sub={`${open.amount} ${open.symbol}, to ${open.land}`}
              onPress={() => {
                setAway(Math.max(0, away$.findIndex((c) => c.name === open.from)));
                setResume(open);
                setStep('bridge');
              }}
            />
          ) : null}
          {MONEY_LIVE ? (
            <Option
              icon="seal"
              title="Your Gloam wallet"
              sub="Make what it holds private"
              onPress={() => {
                setOwnStart(undefined);
                setStep('own');
              }}
            />
          ) : null}
          <Option
            icon="wallet"
            title="A wallet"
            sub={`Stablecoins on ${HOME.length} networks`}
            onPress={() => {
              setFrom('wallet');
              setStep('wallet');
            }}
          />
          <Option icon="exchange" title="Another chain" sub={STABLES_ONLY ? (BRIDGE_LIVE ? 'Stablecoins from Solana and more' : 'Stablecoins from Tron and more') : BRIDGE_LIVE ? 'Solana, Bitcoin, Tron and more' : 'Bitcoin, Tron, Zcash and more'} onPress={() => setStep('chain')} />
          <Option
            icon="bank"
            title="An exchange"
            sub="Coinbase, Binance, Kraken"
            onPress={() => {
              setFrom('exchange');
              setStep('exchange');
            }}
          />
        </View>
      </Tray>
    );
  }

  if (step === 'own') return <OwnWalletAdd start={ownStart} onClose={onClose} onBack={() => setStep('choose')} />;

  if (step === 'network' || step === 'chain') {
    const list = step === 'network' ? HOME : away$;
    const chosen = step === 'network' ? home : away;
    return (
      <Tray
        page
        title={step === 'network' ? 'Network' : 'From which chain?'}
        stepKey={step}
        onClose={onClose}
        onBack={() => setStep(step === 'network' ? from : 'choose')}>
        <View style={{ marginTop: 12 }}>
          {list.map((c, i) => (
            <Pick
              key={c.name}
              first={i === 0}
              picture={<Image source={c.logo} style={{ width: 40, height: 40, borderRadius: 12 }} />}
              title={c.name}
              sub={c.asset}
              spoken={c.name}
              chosen={step === 'network' ? i === chosen : undefined}
              onPress={() => {
                if (step === 'network' && bridgedIn(c.name)) {
                  // Money on Solana comes over to a Gloam network first.
                  setHome(i);
                  toBridge(c.name);
                } else if (step === 'network') {
                  setHome(i);
                  setStep(from);
                } else {
                  setAway(i);
                  setStep('bridge');
                }
              }}
            />
          ))}
        </View>
      </Tray>
    );
  }

  if (step === 'wallet' || step === 'exchange') {
    const c = HOME[home];
    return (
      <Tray page title={step === 'exchange' ? 'From an exchange' : 'From a wallet'} stepKey={step} onClose={onClose} onBack={() => setStep('choose')}>
        <View style={{ paddingTop: 8 }}>
          <Picker chain={c} label="Network" onPress={() => setStep('network')} />
          {bridgedIn(c.name) ? (
            <View style={{ marginTop: 16, gap: 12 }}>
              <T size={14} tone="soft" style={{ paddingHorizontal: 4 }}>
                {`Money on ${c.name} comes over to a Gloam network first, then you add it privately.`}
              </T>
              <Button label={`Bring it over from ${c.name}`} onPress={() => toBridge(c.name)} />
            </View>
          ) : (
            <Deposit network={c.name} asset={c.asset} sample={c.name === 'Solana' ? DEPOSIT_SOLANA : DEPOSIT} note={`Send ${c.asset} on ${c.name}. The deposit is public; once it lands, where it goes next is not.`} />
          )}
          {/* With real money the balance updates by itself; the sample walks through the wait. */}
          {PREVIEW_MONEY || MONEY_LIVE ? null : (
            <View style={{ marginTop: 10 }}>
              <Button
                label="I've sent it"
                kind="secondary"
                onPress={() => {
                  setDirect(true);
                  setStep('tracking');
                }}
              />
            </View>
          )}
        </View>
      </Tray>
    );
  }

  if (step === 'bridge' && BRIDGE_LIVE) {
    const src = bridgeSource(resume?.from ?? away$[away].name);
    if (src) {
      return (
        <BridgeInFlow
          key={resume?.requestId ?? src.name}
          from={src}
          resume={resume ?? undefined}
          onClose={onClose}
          onBack={() => setStep(resume ? 'choose' : 'chain')}
          onAddPrivately={(start) => {
            setOpen(null);
            setOwnStart(start);
            setStep('own');
          }}
        />
      );
    }
  }

  if (step === 'bridge') {
    const c = AWAY[away];
    return (
      <Tray page title={`From ${c.name}`} stepKey="bridge" onClose={onClose} onBack={() => setStep('chain')}>
        <View style={{ paddingTop: 8 }}>
          <Picker chain={c} label="Chain" onPress={() => setStep('chain')} />
          <Deposit
            // Bringing money over from another chain isn't wired to real money yet: no address shows for it.
            network={MONEY_LIVE ? '' : c.name}
            asset={c.asset}
            sample={c.name === 'Bitcoin' ? 'bc1q9h7k4m2x8v3t5p0s6d2f8j4l1z7c3n9b6v2x5' : c.name === 'Zcash' ? 't1Rm5a8fK2Lq9vX3nB7cD4eG6hJ1kP0sTu' : DEPOSIT}
            note={`Send ${c.asset} from ${c.name}. It's brought over, then made private, usually within a few minutes.`}
          />
          {PREVIEW_MONEY || MONEY_LIVE ? null : (
            <View style={{ marginTop: 10 }}>
              <Button
                label="I've sent it"
                kind="secondary"
                onPress={() => {
                  setDirect(false);
                  setStep('tracking');
                }}
              />
            </View>
          )}
        </View>
      </Tray>
    );
  }

  return <Tracking chain={direct ? HOME[home] : AWAY[away]} direct={direct} onClose={onClose} />;
}

/** The long wait, told honestly: where the money is, how long it's been, what's next. */
function Tracking({ chain, direct, onClose }: { chain: Chain; direct: boolean; onClose: () => void }) {
  const { prefs } = useSession();
  const { record } = useActivity();
  const [stage, setStage] = useState(0);
  const [since] = useState(() => Date.now());
  const stages = direct ? [`Deposit seen on ${chain.name}`, 'Making it private'] : [`Deposit seen on ${chain.name}`, 'Bringing it over', 'Making it private'];

  // The same trip on the Lock Screen and in the Dynamic Island, without the amount.
  useEffect(() => {
    startArriving({ title: `Arriving from ${chain.name}`, detail: stages[0], progress: 0.2, eta: 'About 2 min' });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (stage >= stages.length) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      endArriving({ title: `Arrived from ${chain.name}`, detail: 'Private now', progress: 1, eta: 'Done' });
      // The sample deposit lands as $100 in the coin that network takes (USDC when it was brought over
      // from BTC or ZEC), so history, the balance and the network filter all agree.
      record({ id: `add-${since}`, kind: 'add', who: `From ${chain.name}`, at: Date.now(), usd: 100, coin: coinsIn(chain.asset)[0] ?? 'USDC' });
      if (prefs.notify) notifyArrived();
      return;
    }
    if (stage > 0) updateArriving({ title: `Arriving from ${chain.name}`, detail: stages[stage], progress: 0.2 + stage * 0.3, eta: stage === 1 ? 'About 1 min' : 'Seconds' });
    const t = setTimeout(() => setStage((s) => s + 1), stage === 0 ? 1800 : 2600);
    return () => clearTimeout(t);
  }, [stage, stages.length]); // eslint-disable-line react-hooks/exhaustive-deps

  if (stage >= stages.length) return <EndPage stepKey="arrived" front={<Image source={chain.logo} style={{ width: 96, height: 96, borderRadius: 28 }} />} title="It's private now" sub={`From ${chain.name}. Where it goes next stays hidden.`} onClose={onClose} />;
  return (
    <Tray page title="On its way" stepKey="tracking" onClose={onClose} footer={<Button label="Keep it in the background" kind="secondary" large onPress={onClose} />}>
      <OnItsWay logo={chain.logo} from={`From ${chain.name}`} stages={stages} at={stage} since={since} />
    </Tray>
  );
}

function Picker({ chain, label, onPress }: { chain: Chain; label: string; onPress: () => void }) {
  return (
    <Fact
      first
      label={label}
      value={
        <>
          <Image source={chain.logo} style={{ width: 20, height: 20, borderRadius: 6 }} />
          <T size={14} weight="medium">
            {chain.name}
          </T>
        </>
      }
      onPress={onPress}
    />
  );
}

/** The coin logos for what a network takes, in its own order ("USDT or USDC"): none for BTC or ZEC. */
function coinsIn(asset: string): Coin[] {
  return (['USDC', 'USDT', 'USDG'] as Coin[]).filter((c) => asset.includes(c)).sort((a, b) => asset.indexOf(a) - asset.indexOf(b));
}

function Deposit({ network, asset, sample, note }: { network: string; asset: string; sample: string; note: string }) {
  const [copied, setCopied] = useState(false);
  const address = useDepositAddress(network, sample);
  const coins = coinsIn(asset);
  // A sample address must never reach someone signed in for real: they could send money to it.
  if (PREVIEW_MONEY) return <PreviewNotice title="Deposits open soon" sub="This build signs you in for real, but balances are samples. Don't send money to it yet." />;
  if (!address) return <PreviewNotice title="Not on this network yet" sub="Adding from here comes to the app soon. Use gloam.trade for it today." />;
  return (
    <>
      <QRCard value={address} share={0.28} label={`Your address on ${network} as a QR code`} />
      <View style={{ marginTop: 18, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <T size={15} weight="medium" style={{ flex: 1 }}>
          {address}
        </T>
        {coins.length ? <CoinStack coins={coins} size={22} /> : null}
      </View>
      <T size={14} tone="soft" style={{ marginTop: 8 }}>
        {note}
      </T>
      <View style={{ marginTop: 16 }}>
        <Button
          large
          label={copied ? 'Copied' : 'Copy address'}
          icon={copied ? 'check' : 'copy'}
          onPress={async () => {
            await Clipboard.setStringAsync(address);
            Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
            setCopied(true);
            setTimeout(() => setCopied(false), 1200);
          }}
        />
      </View>
    </>
  );
}

function Option({ icon, title, sub, onPress }: { icon: IconName; title: string; sub: string; onPress: () => void }) {
  const p = usePalette();
  return <Pick first picture={<PickIcon name={icon} size={44} on={p.surface} />} title={title} sub={sub} spoken={`${title}, ${sub}`} onPress={onPress} />;
}
