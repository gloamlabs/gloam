import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState, type ReactNode } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { CopyLine } from '@/components/CopyLine';
import type { Coin } from '@/data/mock';
import { EndPage } from '@/components/EndPage';
import { Fact } from '@/components/Facts';
import type { IconName } from '@/components/Icon';
import { NetworkPage } from '@/components/NetworkPage';
import { OnItsWay } from '@/components/OnItsWay';
import { Pick, PickIcon, Picks } from '@/components/Picks';
import { QRCard } from '@/components/QRCard';
import { NETWORKS, networkNamed } from '@/data/networks';
import { CHAIN_ASSETS, OPEN_CHAINS, chainNamed } from '@/money/chains/assets';
import { toAdd, useBeingAdded } from '@/money/chains/beingAdded';
import { bringSource, bringStage, bringStages, BRING_ENDS } from '@/money/chains/bringIn';
import { useBringIns } from '@/money/chains/BringInProvider';
import { useChains, type ChainAccount } from '@/money/chains/ChainsProvider';
import { unitsText } from '@/money/chains/rules';
import { STABLES_ONLY } from '@/data/flags';
import { MONEY_LIVE, PREVIEW_MONEY } from '@/data/mode';
import { BridgeInFlow } from '@/flows/BridgeIn';
import { BringOnItsWay, BringToStarknet, canGo, type BringApi, type BringStart } from '@/flows/BringToStarknet';
import { ChainAddFlow } from '@/flows/ChainAddFlow';
import { OpenChainAccount } from '@/flows/OpenChainAccount';
import { FeeMissing, FeePage } from '@/flows/FeePage';
import { BRIDGE_SOURCES, bridgeRow, bridgeSource, bridgeStatus, landsFrom, onGloam, openFor, type BridgeLand, type BridgeStage, type OpenBridge } from '@/money/bridgeIn';
import { useMoney } from '@/money/MoneyProvider';
import { MONEY_NETWORKS } from '@/money/config';
import { openBridges } from '@/money/openBridges';
import { useDepositAddress } from '@/money/addresses';
import { commas } from '@/data/amounts';
import { units, type FeeCheck, type WalletHolding } from '@/money/deposit';
import { readAllHoldings, useWalletFunds } from '@/money/walletFunds';
import { OwnWalletAdd } from '@/flows/OwnWalletAdd';
import { notifyArrived } from '@/notify';
import { useSession } from '@/session';
import { useActivity } from '@/activity';
import { PreviewNotice } from '@/components/PreviewNotice';
import { endArriving, startArriving, updateArriving } from '@/live/arriving';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { usePalette } from '@/theme';

type Step = 'choose' | 'own' | 'tostark' | 'coming' | 'wallet' | 'exchange' | 'list' | 'lands' | 'fee' | 'bridge' | 'tracking' | 'open' | 'private';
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

/** With real money: the chains a deposit address can come from (money/bridgeIn). The ones Gloam lives on, Solana included, take money straight in. */
const AWAY_LIVE: Chain[] = BRIDGE_SOURCES.filter((s) => !onGloam(s) && !chainNamed(s.name)).map((s) => ({ name: s.name, logo: s.logo, asset: s.coins.map((c) => c.symbol).join(' or ') }));
/** Real money, real addresses: never in a build that only signs in for real. */
const BRIDGE_LIVE = MONEY_LIVE && !PREVIEW_MONEY;
/** Solana and Starknet: money sent there lands in the private account's own address, in the open, then goes private (ChainAddFlow). */
const ownAccount = (name: string) => {
  const chain = MONEY_LIVE ? chainNamed(name) : null;
  return chain === 'solana' || chain === 'starknet' ? chain : null;
};

const DEPOSIT = '0x7a3f9c2b18e4d5a6f0b3c9e1d2a4b6c8e0f1c21e';
/** Solana takes its own kind of address, never a 0x one. */
const DEPOSIT_SOLANA = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU';

export function AddFlow({ onClose, onAddPhone, start }: { onClose: () => void; /** Opens Add this phone, which brings accounts opened on gloam.trade. */ onAddPhone?: () => void; /** The flow check opens on one page. */ start?: { step: Step; network: string; bring?: BringApi; orders?: { order: OpenBridge; stage: BridgeStage | null }[] } }) {
  const [step, setStep] = useState<Step>(start?.step ?? 'choose');
  const { startNetwork } = useSession();
  // Starts on the network Home is on, else your default.
  const [home, setHome] = useState(() => Math.max(0, HOME.findIndex((n) => n.name === (start?.network ?? startNetwork))));
  const [away, setAway] = useState(0);
  const [from, setFrom] = useState<'wallet' | 'exchange'>('wallet');
  /** Where the tracked deposit comes from: a Gloam network directly, or another chain bridged in. */
  const [direct, setDirect] = useState(false);
  const away$ = BRIDGE_LIVE ? AWAY_LIVE : AWAY;
  /** Bridge orders kept on the phone (money/openBridges), and where gloam.trade says each one is. */
  const [orders, setOrders] = useState<{ order: OpenBridge; stage: BridgeStage | null }[]>(start?.orders ?? []);
  const shown = Boolean(start?.orders);
  const [resume, setResume] = useState<OpenBridge | null>(null);
  /** What "Add it privately" opens on after a bridge lands. */
  const [ownStart, setOwnStart] = useState<BringStart | undefined>(undefined);
  /** Where the list was opened from, to go back there. */
  const [listFrom, setListFrom] = useState<'choose' | 'wallet' | 'exchange'>('choose');
  /** A Gloam network's money that should land on another one. */
  const [over, setOver] = useState<BridgeLand | null>(null);
  const [short, setShort] = useState<FeeCheck | null>(null);
  const chains = useChains();
  const { depositAddress: wallet, status: opening } = useMoney();
  const here = HOME[home];
  // What has landed on the network whose address is on screen, looked for while it is.
  const showing = MONEY_LIVE && (step === 'wallet' || step === 'exchange');
  const funds = useWalletFunds(showing ? (MONEY_NETWORKS.find((n) => n.name === here.name) ?? null) : null);
  const starkAccount = chains.accounts.find((a) => a.chain === 'starknet' && a.address) ?? null;
  /** The network on screen when its money goes to an account of its own, and that account: one with money to add first, then the one in use. */
  const chain = ownAccount(here.name);
  const worth = (a: ChainAccount) => (toAdd(a).length ? 2 : 0) + Number(Object.values(a.balances).some((u) => u > 0n));
  const own = chain ? (chains.accounts.filter((a) => a.chain === chain && a.address).sort((x, y) => worth(y) - worth(x))[0] ?? null) : null;
  /** Money going from the Gloam wallet into Starknet: what it starts from, and the ones on their way. */
  const { list: coming } = useBringIns();
  const adding = useBeingAdded();
  const [toStark, setToStark] = useState<BringStart | undefined>(undefined);
  const [looking, setLooking] = useState<string | null>(null);
  /** The account being added from, as it read when the page opened: the add empties what it shows. */
  const [making, setMaking] = useState<ChainAccount | null>(null);
  const { refresh } = chains;
  const watchOwn = showing && Boolean(own);
  const watchStark = watchOwn && chain === 'starknet';
  /** What the Gloam wallet holds that has a way to Starknet; null until it has been read. */
  const [movable, setMovable] = useState<WalletHolding[] | null>(null);
  useEffect(() => {
    if (!watchStark || !wallet) return;
    let live = true;
    readAllHoldings(wallet).then(
      (all) => live && setMovable(canGo(all)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [watchStark, wallet]);
  useEffect(() => {
    if (!watchOwn) return;
    const id = setInterval(refresh, 15_000);
    return () => clearInterval(id);
  }, [watchOwn, refresh]);
  useEffect(() => {
    if (!BRIDGE_LIVE || !wallet || step !== 'choose' || shown) return;
    let live = true;
    const look = async () => {
      const kept = (await openBridges()).filter((o) => openFor(o, wallet) && bridgeSource(o.from));
      if (!live) return;
      setOrders((was) => kept.map((order) => ({ order, stage: was.find((x) => x.order.requestId === order.requestId)?.stage ?? null })));
      for (const order of kept) {
        void bridgeStatus(order.requestId, order.depositAddress).then((s) => {
          if (live && s) setOrders((was) => was.map((x) => (x.order.requestId === order.requestId ? { order, stage: s.stage } : x)));
        });
      }
    };
    // Again each time the list shows: an order opened from it may have ended or been let go of.
    void look();
    return () => {
      live = false;
    };
  }, [wallet, step, shown]);
  const toBridge = (name: string) => {
    setAway(Math.max(0, away$.findIndex((c) => c.name === name)));
    setResume(null);
    setOver(null);
    setStep('bridge');
  };
  const toList = (back: 'choose' | 'wallet' | 'exchange') => {
    setListFrom(back);
    setStep('list');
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
          {orders.map(({ order, stage }) => {
            const row = bridgeRow(order, stage);
            return row ? (
              <Option
                key={order.requestId}
                icon="clock"
                title={row.title}
                sub={row.sub}
                onPress={() => {
                  setAway(Math.max(0, away$.findIndex((c) => c.name === order.from)));
                  setResume(order);
                  setStep('bridge');
                }}
              />
            ) : null;
          })}
          {coming.map((r) => (
            <Option
              key={r.id}
              icon="clock"
              title={r.end ? `${BRING_ENDS[r.end.state]}, from ${bringSource(r).name}` : `On its way from ${bringSource(r).name}`}
              sub={r.end ? `${commas(r.paid)} ${r.symbol}, for Starknet` : `${commas(r.paid)} ${r.symbol} · ${bringStages(bringSource(r).name)[bringStage(r)]}`}
              onPress={() => {
                setLooking(r.id);
                setStep('coming');
              }}
            />
          ))}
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
          <Option
            icon="exchange"
            title="Another chain"
            sub={BRIDGE_LIVE ? `Robinhood Chain, Solana, Tron and ${HOME.length + away$.filter((c) => !HOME.some((h) => h.name === c.name)).length - 3} more` : STABLES_ONLY ? 'Stablecoins from Tron and more' : 'Bitcoin, Tron, Zcash and more'}
            onPress={() => {
              setFrom('wallet');
              toList('choose');
            }}
          />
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

  if (step === 'own') {
    return (
      <OwnWalletAdd
        start={ownStart}
        onClose={onClose}
        onBack={() => setStep('choose')}
        onStarknet={
          starkAccount
            ? (from) => {
                setOwnStart(from);
                setToStark(from);
                setStep('tostark');
              }
            : undefined
        }
      />
    );
  }
  if (step === 'tostark' && starkAccount) {
    return (
      <BringToStarknet
        account={starkAccount}
        start={toStark}
        onClose={onClose}
        onBack={() => setStep(toStark ? 'own' : from)}
        onLands={toStark ? () => setStep('own') : undefined}
        api={start?.bring}
      />
    );
  }
  if (step === 'coming' && looking) return <BringOnItsWay id={looking} onClose={onClose} />;

  if (step === 'list') {
    // Every network in one place. The ones Gloam lives on need no bridge: money sent there is there.
    const coins = (asset: string) => asset.split(/, | or /);
    const brought = away$.filter((c) => !HOME.some((h) => h.name === c.name));
    return (
      <NetworkPage
        title="Network"
        ask={'Which network\nis it on?'}
        stepKey="list"
        groups={[
          { label: 'Straight in, no bridge', rows: HOME.map((c) => ({ id: c.name, name: c.name, logo: c.logo, coin: coins(c.asset) })) },
          { label: 'Brought over for you', rows: brought.map((c) => ({ id: c.name, name: c.name, logo: c.logo, coin: coins(c.asset) })) },
        ]}
        value={listFrom === 'choose' ? undefined : here.name}
        onPick={(name) => {
          const at = HOME.findIndex((c) => c.name === name);
          if (at < 0) return toBridge(name);
          setHome(at);
          setStep(from);
        }}
        onClose={onClose}
        onBack={() => setStep(listFrom)}
      />
    );
  }

  if (step === 'fee' && short) return <FeePage fee={short} onClose={onClose} onBack={() => setStep(from)} onReady={() => setStep(from)} />;

  if (step === 'open' && chain) return <OpenChainAccount only={chain} onAddPhone={onAddPhone} onClose={onClose} onBack={() => setStep(from)} onOpened={() => setStep(from)} />;
  if (step === 'private' && making) return <ChainAddFlow account={making} onClose={onClose} />;

  if (step === 'lands') {
    const src = bridgeSource(here.name);
    return (
      <NetworkPage
        title="Lands on"
        ask={'Where should\nit land?'}
        stepKey="lands"
        groups={[
          { label: 'Stays there, no bridge', rows: [{ id: here.name, name: here.name, logo: here.logo, coin: here.asset.split(/, | or /) }] },
          { label: 'Brought over for you', rows: src ? landsFrom(src).map((l) => ({ id: l.name, name: l.name, logo: networkNamed(l.name).logo, coin: l.symbol })) : [] },
        ]}
        value={here.name}
        onPick={(name) => {
          const land = src ? landsFrom(src).find((l) => l.name === name) : undefined;
          if (!land) return setStep(from);
          setOver(land);
          setResume(null);
          setStep('bridge');
        }}
        onClose={onClose}
        onBack={() => setStep(from)}
      />
    );
  }

  if (step === 'wallet' || step === 'exchange') {
    const c = here;
    const title = step === 'exchange' ? 'From an exchange' : 'From a wallet';
    const coins = chain ? [...CHAIN_ASSETS[chain]].sort((x, y) => Number(y.stable) - Number(x.stable)) : [];
    const waiting = own && !adding.has(own.id) ? toAdd(own) : [];
    const failed = chains.failed.some((f) => f.chain === chain);
    const finding = !failed && (chains.status === 'reading' || !chains.settled || opening === 'opening');
    const landed = funds?.holdings ?? [];
    const fee = funds?.fee?.missing ? funds.fee : null;
    // Money that is there already is one tap from being private: its own network, its own coin.
    const next =
      own && waiting.length
        ? {
            says: `${waiting.map((x) => `${unitsText(own.waiting![x.id]!, x.decimals, x.stable)} ${x.symbol}`).join(' and ')} ${waiting.length > 1 ? 'are' : 'is'} in your account`,
            label: 'Make it private',
            go: () => {
              setMaking(own);
              setStep('private');
            },
          }
        : landed.length
          ? {
              says: `${landed.map((h) => `${units(h.balance, h.token.decimals)} ${h.token.symbol}`).join(' and ')} ${landed.length > 1 ? 'are' : 'is'} in your Gloam wallet`,
              label: 'Make it private',
              go: () => {
                setOwnStart(landed.length === 1 ? { chainId: landed[0].net.chainId, token: landed[0].token.address } : undefined);
                setStep('own');
              },
            }
          : null;
    return (
      <Tray
        page
        title={title}
        stepKey={step}
        onClose={onClose}
        onBack={() => setStep('choose')}
        footer={
          next ? (
            <View style={{ gap: 12 }}>
              <T size={14} weight="medium" announce style={{ textAlign: 'center' }}>
                {next.says}
              </T>
              <Button label={next.label} large onPress={next.go} />
            </View>
          ) : undefined
        }>
        <View style={{ paddingTop: 8 }}>
          <Picker chain={c} label="Network" onPress={() => toList(step)} />
          {chain && !own ? (
            <View style={{ marginTop: 26 }}>
              <T size={28} weight="medium" tight>
                {failed ? `${c.name} didn’t\nanswer` : `${c.name} has an\naccount of its own`}
              </T>
              <T size={14} tone="soft" style={{ marginTop: 6, marginBottom: 22 }}>
                {failed ? 'Your account is safe. Its address shows here once it can be read.' : finding ? 'Looking for yours.' : 'Open it once on this phone, and money can come in here.'}
              </T>
              {failed ? <Button label="Try again" large busy={chains.status === 'reading'} onPress={refresh} /> : <Button label="Open it" large busy={finding} onPress={() => setStep('open')} />}
            </View>
          ) : (
            <Deposit
              network={c.name}
              asset={c.asset}
              own={own?.address}
              sample={c.name === 'Solana' ? DEPOSIT_SOLANA : DEPOSIT}
              note={
                chain
                  ? `Send only ${coins.map((x) => x.symbol).join(', ').replace(/, ([^,]*)$/, ' or $1')}, only on ${c.name}. It lands in your own account there, in the open, and then you make it private.`
                  : `Send ${c.asset} on ${c.name}. It lands in your Gloam wallet, in the open, and then you make it private.`
              }>
              {fee ? (
                <FeeMissing
                  fee={fee}
                  onPress={() => {
                    setShort(fee);
                    setStep('fee');
                  }}
                />
              ) : null}
              {chain === 'starknet' && movable !== null && movable.length ? (
                <Picks>
                  <Pick
                    first
                    picture={<PickIcon name="seal" />}
                    title="From your Gloam wallet"
                    sub={movable.length === 1 ? `${units(movable[0].balance, movable[0].token.decimals)} ${movable[0].token.symbol} on ${movable[0].net.name}` : `${movable.length} coins it holds can go`}
                    spoken="Move money here from your Gloam wallet"
                    onPress={() => {
                      setToStark(undefined);
                      setStep('tostark');
                    }}
                  />
                </Picks>
              ) : null}
              {BRIDGE_LIVE && bridgeSource(c.name) ? (
                <Fact
                  first
                  label="Lands on"
                  value={c.name}
                  hint="Changes where it lands"
                  onPress={() => setStep('lands')}
                />
              ) : null}
            </Deposit>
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
    const src = bridgeSource(resume?.from ?? (over ? here.name : away$[away].name));
    if (src) {
      return (
        <BridgeInFlow
          key={resume?.requestId ?? src.name}
          from={src}
          lands={over ?? undefined}
          resume={resume ?? undefined}
          onClose={onClose}
          onBack={() => setStep(resume ? 'choose' : over ? 'lands' : 'list')}
          onAddPrivately={(start) => {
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
      <Tray page title={`From ${c.name}`} stepKey="bridge" onClose={onClose} onBack={() => setStep('list')}>
        <View style={{ paddingTop: 8 }}>
          <Picker chain={c} label="Chain" onPress={() => setStep('list')} />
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

function Deposit({ network, asset, sample, note, own, children }: { network: string; asset: string; sample: string; note: string; /** The address when it isn't the Gloam wallet's (Starknet's own account). */ own?: string; children?: ReactNode }) {
  const wallet = useDepositAddress(network, sample);
  const address = own ?? wallet;
  // A sample address must never reach someone signed in for real: they could send money to it.
  if (PREVIEW_MONEY) return <PreviewNotice title="Deposits open soon" sub="This build signs you in for real, but balances are samples. Don't send money to it yet." />;
  if (!address) return <PreviewNotice title="Your wallet isn't open yet" sub="Give it a moment, then try again." />;
  return (
    <View>
      <QRCard value={address} share={0.26} label={`Your address on ${network} as a QR code`} />
      <View style={{ marginTop: 14 }}>
        <CopyLine text={address} spoken={`Copy your address on ${network}`} />
      </View>
      <T size={14} tone="soft" style={{ marginTop: 12, marginBottom: 14 }}>
        {note}
      </T>
      <View style={{ gap: 8 }}>{children}</View>
    </View>
  );
}

function Option({ icon, title, sub, onPress }: { icon: IconName; title: string; sub: string; onPress: () => void }) {
  const p = usePalette();
  return <Pick first picture={<PickIcon name={icon} size={44} on={p.surface} />} title={title} sub={sub} spoken={`${title}, ${sub}`} onPress={onPress} />;
}
