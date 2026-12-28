import { usePhone } from '@/components/PhoneLink';
import { PairedHome, PairTray } from '@/components/PairedHome';
import { Redirect } from 'expo-router';
import { useEffect, useMemo, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';
import Animated, { useAnimatedRef } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { takeAsked, useAsked, type Action } from '@/actions';
import { BalanceHero, UnderBalance } from '@/components/BalanceHero';
import { Button } from '@/components/Button';
import { HERO_H } from '@/components/BalanceLines';
import { Skeleton } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { usePullRefresh } from '@/components/PullRefresh';
import { T } from '@/components/T';
import { goTab, useBarSpace } from '@/components/TabBar';
import { Faces, Notice, Pictures, Tile, Tiles, TileSoon, Way } from '@/components/Tile';
import { HomeHeader } from '@/components/HomeHeader';
import { lineHeights, NO_LINES, type Span } from '@/data/balanceLine';
import { kindOf, type Kind } from '@/data/cash';
import { usd, type Move } from '@/data/mock';
import { useActivity } from '@/activity';
import { useAuth } from '@/auth/Auth';
import { spokenMove } from '@/components/MoveRow';
import { ReceiptTray } from '@/flows/ReceiptTray';
import { BackupTray } from '@/flows/BackupTray';
import { WebBackupTray } from '@/flows/WebBackupTray';
import { LiveBackupTray } from '@/flows/LiveBackupTray';
import { AddPhoneTray } from '@/flows/AddPhoneTray';
import { finished } from '@/money/payrollBook';
import { dueShort } from '@/money/paydayCalendar';
import { usePayroll } from '@/payroll';
import { NOT_IN } from '@/money/history';
import { useMoney } from '@/money/MoneyProvider';
import type { PaymentRunView } from '@/money/multiSend';

import { COIN_NETWORK, NETWORKS } from '@/data/networks';
import { AddFlow } from '@/flows/AddFlow';
import { ALL, NetworkTray } from '@/flows/NetworkTray';
import { SavedHome } from '@/components/SavedHome';
import { MONEY_LIVE, MONEY_SEND_LIVE, PREVIEW_MONEY } from '@/data/mode';
import { takeIncoming, useIncoming } from '@/links/opened';
import { CashPage } from '@/flows/CashPage';
import { ChainReceiveFlow } from '@/flows/ChainReceiveFlow';
import { ChainAddFlow } from '@/flows/ChainAddFlow';
import { ChainSendFlow, type ChainSendMode } from '@/flows/ChainSendFlow';
import { ChainsTray } from '@/flows/ChainsTray';
import { CHAIN_ASSETS, CHAIN_NETWORK, chainList, chainNamed } from '@/money/chains/assets';
import { useBringing } from '@/money/chains/BringInProvider';
import { useChains, type ChainAccount } from '@/money/chains/ChainsProvider';
import { unitsText } from '@/money/chains/rules';
import { MoveFlow } from '@/flows/MoveFlow';
import { handOff } from '@/components/Tray';
import { ClaimFlow } from '@/flows/ClaimFlow';
import { ReceiveFlow } from '@/flows/ReceiveFlow';
import { SwapFlow } from '@/flows/SwapFlow';
import { ProveFundsFlow } from '@/flows/ProveFundsFlow';
import { SendFlow } from '@/flows/SendFlow';
import { useSession } from '@/session';
import { tokenLogo } from '@/money/tokenLogo';
import { EarnPage } from '@/flows/EarnPage';
import { InvestPage } from '@/flows/InvestPage';
import { howMany } from '@/flows/Payday';
import { PayrollPage } from '@/flows/PayrollPage';
import { PayrollApprove } from '@/flows/PayrollRun';
import { useRows } from '@/money/rows';
import { WalletNameTray } from '@/flows/WalletNameTray';
import { CoinStacks } from '@/components/CoinStacks';
import { useEarnRate } from '@/money/earnRate';
import { MARGIN, usePalette } from '@/theme';

type Open = null | 'pair' | 'webbackup' | 'snapshot' | 'send' | 'receive' | 'add' | 'cash' | 'cashout' | 'backup' | 'livebackup' | 'start' | 'addphone' | 'network' | 'receipt' | 'claim' | 'swap' | 'prove' | 'move' | 'chains' | 'chainmove' | 'chainreceive' | 'chainadd' | 'walletname' | 'earn' | 'invest' | 'payroll';

/** The balance and its lines take about a quarter of the screen; the tiles share what is left, so Home is one screen. */
const heroOn = (screen: number) => Math.round(Math.min(232, Math.max(HERO_H, screen * 0.24)));

/** What a tile shows before it holds anything. */
const CASH_LOGOS = [tokenLogo('USDC'), tokenLogo('USDT')].flatMap((l) => l ?? []);
const COIN_LOGOS = [tokenLogo('ETH'), tokenLogo('BNB')].flatMap((l) => l ?? []);

/** `start` is for the dev screens: a page to open on. */
export default function Home({ start = null }: { start?: Open }) {
  const phone = usePhone();
  const p = usePalette();
  const { height: screen, fontScale } = useWindowDimensions();
  const stack = fontScale >= 1.3;
  const hero = heroOn(screen);
  const insets = useSafeAreaInsets();
  const pullRefresh = usePullRefresh(insets.top + 10);
  const barSpace = useBarSpace();
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const session = useSession();
  const [open, setOpen] = useState<Open>(start);
  const sealed = session.hidden;
  const { team, current: paying, running: isPaying, approval: approving, calendar: paydays, today } = usePayroll();
  const paidSoFar = paying?.rows.filter((r) => r.state === 'paid').length ?? 0;
  const payday = paying && !finished(paying.status) ? (isPaying ? `Paying ${paidSoFar + 1} of ${paying.rows.filter((r) => r.state !== 'left').length}` : approving && approving.k !== 'approved' ? 'Not approved yet' : 'Not finished') : team.people.length ? (paydays && dueShort(paydays, today)) ?? howMany(team.people.length) : 'Pay a team';
  const { moves, record, balanceOn, lineOn } = useActivity();
  const auth = useAuth();
  const money = useMoney();
  const [receipt, setReceipt] = useState<Move | null>(null);
  // Kept in the session, so it holds across tabs and Receive, Add and Send start on it.
  const net = session.view;
  const chains = useChains();
  // Home on a chain with accounts of its own (Solana, Starknet, Stellar): Send and Cash out go from that chain's account, never from a vault elsewhere.
  const chainView = chainNamed(net);
  const [chainMove, setChainMove] = useState<{ account: ChainAccount; mode: ChainSendMode } | null>(null);
  const startMove = (mode: ChainSendMode) => {
    if (!chainView) return setOpen(mode);
    const funded = chains.accounts.filter((a) => a.chain === chainView && a.address && Object.values(a.balances).some((u) => u > 0n));
    if (funded.length === 1) {
      setChainMove({ account: funded[0], mode });
      setOpen('chainmove');
    } else setOpen('chains');
  };
  // Receive there shows that chain's private account; with none on this phone yet, how to bring one.
  const chainHere = chainView ? chains.accounts.filter((a) => a.chain === chainView && a.address) : [];
  // Funded first, so the account you use is the one shown.
  const receiveOn = [...chainHere].sort((x, y) => Number(Object.values(y.balances).some((u) => u > 0n)) - Number(Object.values(x.balances).some((u) => u > 0n)));
  const startReceive = () => setOpen(!chainView ? 'receive' : receiveOn.length ? 'chainreceive' : 'chains');
  const bringing = useBringing();
  // USDC that reached a Starknet account's own address (from an exchange or a wallet) and isn't private yet.
  const waitingOn = chainView === 'starknet' ? chainHere.find((a) => !bringing.has(a.id) && Object.values(a.waiting ?? {}).some((u) => u > 0n)) : undefined;
  // The sheet keeps the account as it read when it opened: the add empties what it shows.
  const [adding, setAdding] = useState<ChainAccount | null>(null);
  const waitingAsset = waitingOn ? CHAIN_ASSETS.starknet.find((x) => (waitingOn.waiting?.[x.id] ?? 0n) > 0n) : undefined;

  // A payment from several balances that stopped partway: Home says so, whatever network it shows.
  const { listPayments, readAt } = money;
  const [unsent, setUnsent] = useState<PaymentRunView[]>([]);
  const canList = Boolean(listPayments);
  const settledSheets = open === null;
  useEffect(() => {
    if (!settledSheets) return;
    if (!listPayments) return;
    let live = true;
    // Send reads the same list and says so when it can't be opened; here it is only a reminder.
    listPayments().then((list) => live && setUnsent(list), () => {});
    return () => {
      live = false;
    };
  }, [canList, readAt, settledSheets]); // eslint-disable-line react-hooks/exhaustive-deps
  const partway = canList ? unsent[0] : undefined;

  const onNet = (m: Move) => net === ALL || (m.network ?? COIN_NETWORK[m.coin]) === net;
  // Payments still on their way (an add being made private, a payment waiting to be secured, a refund): one small pill.
  const inflight = moves.filter((m) => m.state === 'arriving' && onNet(m));
  const settled = moves.filter((m) => m.state !== 'arriving' && onNet(m));
  const openReceipt = (m: Move) => {
    setReceipt(m);
    setOpen('receipt');
  };
  const shown = balanceOn(net);
  // How far back the lines go. The past comes from what this phone already holds (data/balanceLine).
  const [span, setSpan] = useState<Span>('month');
  const heights = useMemo(() => (shown > 0 || settled.length > 0 ? lineHeights(lineOn(net, span), hero - 100) : NO_LINES), [lineOn, net, span, shown, settled.length, hero]);
  const rows = useRows();
  const held = rows.filter((r) => r.usd > 0 && (net === ALL || r.network === net));
  // Cash is dollars and euros; any other coin has a price of its own, and a tile of its own once there is some.
  const part = (kind: Kind) => {
    const list = held.filter((r) => kindOf(r.symbol) === kind);
    return { usd: list.reduce((t, r) => t + r.usd, 0), logos: [...new Set(list.flatMap((r) => r.logo ?? []))].slice(0, 3) };
  };
  const rate = useEarnRate();
  const cash = part('cash');
  const coins = part('coins');
  /** A page about your money opens on the money; while it can't be read, the tap reads it again. */
  const look = (page: Open) => (canUse ? setOpen(page) : money.refresh());
  // Money left in a network's old vault, on the network Home shows (the post-quantum move, money/pq).
  const oldVault = MONEY_LIVE ? money.holdings.filter((h) => h.vault === 'old' && (net === ALL || h.network === net)).reduce((s, h) => s + h.usd, 0) : 0;
  const chosen = NETWORKS.find((n) => n.name === net);

  // A request or claim link the app was opened with. It waits for sign-in, Face ID and anything
  // already open, so a payment in progress is never cut off; closing its flow lets it go.
  const incoming = useIncoming();
  const available = !MONEY_LIVE || money.status === 'ready';
  const missing = MONEY_LIVE && money.status === 'nobackup';
  const stale = MONEY_LIVE && !!money.error;
  const pending = !available && !missing && !stale;
  // No backup on this account: someone new (or a web wallet not added here yet), or a wallet that moved to gloam.trade.
  const label = missing ? (money.moved ? 'On gloam.trade' : 'Not set up yet') : stale ? 'Balance unavailable' : 'Loading balance…';
  const canUse = available && !stale;
  // Solana and Starknet are read on their own. Until they are, the total says what it lacks, and never a zero that isn't one.
  const onView = (c: Parameters<typeof chainList>[0][number]) => net === ALL || CHAIN_NETWORK[c] === net;
  const reading = MONEY_LIVE && available ? chains.unread.filter(onView) : [];
  const unreadable = MONEY_LIVE && available ? chains.failed.filter((f) => onView(f.chain)) : [];
  const nothingSure = shown < 0.005 && (reading.length > 0 || unreadable.some((f) => !f.counted));
  const total = available && !nothingSure ? shown : null;
  const notYet = reading.length ? 'Loading' : 'Unavailable';
  const fromLink = canUse && MONEY_LIVE && session.onboarded && open === null ? incoming : null;
  // The real wallet wins: the old read-only pairing never sits in front of it. With the wallet here
  // (joined, or its backup opened) or none yet (Home offers Add this phone), it stops being picked.
  const native = MONEY_LIVE && (!!money.joined || money.status === 'ready' || money.status === 'nobackup');
  const canAddPhone = canUse && money.backupKey === 'signature' && !money.joined;
  // Nothing here yet: Home leads with the ways money comes in, not with an empty chart and empty tiles.
  const firstDay = canUse && chains.settled && !nothingSure && shown < 0.005 && settled.length === 0 && inflight.length === 0;
  const unpick = phone?.selected && native ? phone.choose : null;
  useEffect(() => {
    if (unpick) unpick(false);
  }, [unpick]);

  // Something picked at the foot (which stands above every tab): started here, once nothing else is open.
  const asked = useAsked();
  const begin = (action: Action | 'payroll') => {
    if (action === 'send' || action === 'cashout') startMove(action);
    else if (action === 'receive') startReceive();
    else setOpen(action);
  };
  useEffect(() => {
    // Cash has Receive and Send at its own foot, and what they start takes the page's place.
    if (!asked || (open !== null && open !== 'cash')) return;
    // Asked for as the app opened, from a reminder: it waits for the balance.
    if (asked === 'payroll' && !canUse) return;
    // A frame later, so the menu is already on its way down when the sheet comes up.
    const next = requestAnimationFrame(() => {
      takeAsked();
      if (!canUse) return;
      if (open) handOff();
      begin(asked);
    });
    return () => cancelAnimationFrame(next);
  }, [asked, open, canUse]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!session.onboarded) return <Redirect href="/welcome" />;

  // Builds with real money never show the read-only view: the wallet itself comes over with Add this phone.
  if (phone?.selected && !MONEY_LIVE && open === 'pair') setOpen(null);
  if (phone?.selected && !MONEY_LIVE && (!open || open === 'pair')) return <PairedHome />;
  if (PREVIEW_MONEY || open === 'snapshot') {
    return <SavedHome key={auth.address ?? 'signed-out'} onClose={PREVIEW_MONEY ? undefined : () => setOpen(null)} />;
  }

  return (
    <View style={{ flex: 1, backgroundColor: p.bg }}>
      {/* Cash leaves the button at the foot within a screen reader's reach, so what is behind it hides itself. */}
      <View style={{ flex: 1 }} accessibilityElementsHidden={open === 'cash'} importantForAccessibility={open === 'cash' ? 'no-hide-descendants' : 'auto'}>
      <Animated.ScrollView ref={scrollRef} {...pullRefresh.scroll} contentContainerStyle={{ flexGrow: 1, paddingTop: insets.top + 4, paddingBottom: barSpace, paddingHorizontal: MARGIN }} showsVerticalScrollIndicator={false}>
        {pullRefresh.spacer}
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 44 }}>
          <Press haptic="select" onPress={() => setOpen('walletname')} accessibilityLabel={`${session.prefs.walletName}, your wallet`} accessibilityHint="Changes its name" style={{ height: 44, justifyContent: 'center', paddingRight: 16, flexShrink: 1 }}>
            <T size={17} weight="medium" numberOfLines={1}>
              {session.prefs.walletName}
            </T>
          </Press>
        </View>

        <View style={{ marginTop: 18 }}>
          <BalanceHero
            title={`${chosen ? `Private balance on ${net}` : 'Private balance'}${reading.length && total !== null ? ` · ${chainList(reading)} loading` : ''}`}
            value={total}
            sealed={sealed}
            heights={heights}
            height={hero}
            onSeal={session.setHidden}
            instead={
              pending || reading.length ? (
                <Skeleton width={196} height={48} radius={14} />
              ) : (
                <T size={28} weight="medium" tight>
                  {available ? 'Balance unavailable' : label}
                </T>
              )
            }
          />
          {inflight.length > 0 ? (
            <Press
              haptic="select"
              scaleTo={0.985}
              onPress={() => (inflight.length === 1 ? openReceipt(inflight[0]) : goTab('/history'))}
              accessibilityLabel={inflight.length === 1 ? spokenMove(inflight[0], sealed, inflight[0].kind === 'out' ? (inflight[0].eta ?? 'on its way').toLowerCase() : inflight[0].eta ? `arriving, ${inflight[0].eta.toLowerCase()}` : 'arriving') : `${inflight.length} payments on their way`}
              accessibilityHint={inflight.length === 1 ? 'Opens the receipt' : 'Opens your activity'}
              style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
              <T size={13} weight="medium" numberOfLines={1} style={{ flexShrink: 1 }}>
                {inflight.length > 1 ? `${inflight.length} payments on their way` : `${sealed || inflight[0].hiddenAmount ? 'A payment' : `$${usd(inflight[0].usd).whole}.${usd(inflight[0].usd).cents}`}${inflight[0].eta === NOT_IN ? '' : ' on its way'}`}
              </T>
              {inflight.length === 1 && inflight[0].eta ? (
                <T size={13} weight="medium" tone="soft" numberOfLines={1}>
                  {inflight[0].eta}
                </T>
              ) : null}
            </Press>
          ) : available && !firstDay ? (
            <UnderBalance sealed={sealed} span={span} onSpan={setSpan} />
          ) : pending ? (
            <View style={{ height: 44 }} />
          ) : null}
        </View>

        {MONEY_LIVE && !MONEY_SEND_LIVE && canUse ? (
          <T size={14} tone="soft" style={{ marginTop: 6 }}>
            Preview · Payments won’t be submitted
          </T>
        ) : null}

        {/* What needs you, before what you have. */}
        <View style={{ gap: 10, marginTop: 10 }}>
          {stale ? <Notice title={available ? 'Showing the last balance' : 'Couldn’t refresh'} sub="Tap to try again" onPress={money.refresh} announce /> : null}
          {unreadable.length ? (
            <Notice
              title={`${chainList(unreadable.map((f) => f.chain))} didn’t load`}
              sub={unreadable.every((f) => f.counted) ? 'Showing the last balance. Tap to try again' : 'Not in this total. Tap to try again'}
              onPress={chains.refresh}
              announce
            />
          ) : null}
          {waitingOn && waitingAsset ? (
            <Notice
              title={`${sealed ? 'Some' : unitsText(waitingOn.waiting?.[waitingAsset.id] ?? 0n, waitingAsset.decimals, waitingAsset.stable)} ${waitingAsset.symbol} isn’t private yet`}
              sub="Add it to your balance"
              onPress={() => {
                setAdding(waitingOn);
                setOpen('chainadd');
              }}
            />
          ) : null}
          {partway ? (
            <Notice
              title={unsent.length > 1 ? `${unsent.length} payments not finished` : `Payment to ${partway.recipient} not finished`}
              sub={unsent.length > 1 ? 'Open them to finish' : `${partway.landed} of ${partway.count} parts sent. Finish it`}
              onPress={() => setOpen('send')}
            />
          ) : null}
          {canUse && oldVault > 0 ? (
            // Money from before the post-quantum move: counted above, listed apart in the balance, moved here once.
            <Notice title={sealed ? 'Some of your balance is in the old vault' : `$${usd(oldVault).whole}.${usd(oldVault).cents} is in the old vault`} sub="Move it once to keep using it" onPress={() => setOpen('move')} />
          ) : null}
          {!session.backedUp && !auth.live && !(canUse && oldVault > 0) ? <Notice title="Back up your wallet" sub="Takes a few seconds" onPress={() => setOpen('backup')} /> : null}
        </View>

        {firstDay ? (
          <View style={{ marginTop: 10 }}>
            {/* The network is chosen inside Cash, and there is no Cash tile here to choose another from. */}
            {chosen ? (
              <View style={{ marginBottom: 6 }}>
                <Way first title="See all networks" sub={`Nothing on ${net} yet`} onPress={() => session.setView(ALL)} />
              </View>
            ) : null}
            {chainView ? (
              // Money for such a chain comes to that chain's own account, never as a Base or Ethereum deposit.
              <>
                <Button label="Receive" large onPress={startReceive} />
                <T size={14} tone="soft" style={{ marginTop: 16 }}>
                  {`Share your private address to get paid on ${net}. Only you will see it here.`}
                </T>
              </>
            ) : (
              <>
                <Button label="Add money" large onPress={() => setOpen('add')} />
                <View style={{ marginTop: 12 }}>
                  <Way first title="Get paid" sub="Share your address or a code" onPress={startReceive} />
                  <Way title="Open a claim link" sub="Someone sent you money" onPress={() => setOpen('claim')} />
                  {canAddPhone ? <Way title="Add this phone" sub="Already on Gloam? Bring that wallet here" onPress={() => setOpen('addphone')} /> : null}
                </View>
              </>
            )}
          </View>
        ) : null}

        {missing ? (
          // Someone new gets one clear start; someone whose wallet lives on gloam.trade gets the way to bring it.
          <View style={{ marginTop: 10 }}>
            <Button label={money.moved ? 'Add this phone' : 'Start your private balance'} large onPress={() => setOpen(money.moved ? 'addphone' : 'start')} />
            <View style={{ marginTop: 12 }}>
              {money.moved ? (
                <T size={14} tone="soft" style={{ paddingVertical: 8 }}>
                  Your wallet is on gloam.trade. Bring it here with a code from Settings there.
                </T>
              ) : (
                <Way first title="Add this phone" sub="Already on Gloam? Bring that wallet here" onPress={() => setOpen('addphone')} />
              )}
              {!money.moved && money.passkeyBackup ? <Way title="Open a passkey backup" onPress={() => setOpen('livebackup')} /> : null}
            </View>
          </View>
        ) : null}
        {phone && !native && (missing || stale || phone.linked) ? (
          <Way first={!missing} title={phone.linked ? 'Show paired wallet' : phone.pending ? 'Finish pairing' : 'Pair existing wallet'} onPress={() => (phone.linked ? phone.choose(true) : setOpen('pair'))} />
        ) : null}
        {/* Someone new has nothing to look at yet: the read-only view is for a wallet that lives on gloam.trade. */}
        {auth.live && ((missing && money.moved) || (stale && !available)) ? <Way first={!missing} title="View a read-only snapshot" onPress={() => setOpen('snapshot')} /> : null}

        {pending ? (
          <Tiles stack={stack}>
            <TileSoon />
            <TileSoon />
            <TileSoon />
            <TileSoon />
          </Tiles>
        ) : null}
        {available && !firstDay ? (
          <Tiles stack={stack}>
            <Tile picture={<Pictures list={cash.logos.length ? cash.logos : CASH_LOGOS} />} label="Cash" {...(nothingSure ? { value: notYet } : { usd: cash.usd, sealed })} hint="Shows where it sits" onPress={() => look('cash')} />
            <Tile picture={<CoinStacks />} label="Earn" value={rate ? `Up to ${rate.says}% APY` : 'On your cash'} hint="Says how it works" onPress={() => setOpen('earn')} />
            <Tile picture={<Pictures list={coins.logos.length ? coins.logos : COIN_LOGOS} />} label="Invest" {...(nothingSure ? { value: notYet } : { usd: coins.usd, sealed })} hint="Shows the coins you hold" onPress={() => look('invest')} />
            <Tile picture={<Faces />} label="Payroll" value={payday} hint="Opens your team" onPress={() => setOpen('payroll')} />
          </Tiles>
        ) : null}
        {canUse && canAddPhone && !firstDay ? (
          <Press haptic="select" onPress={() => setOpen('addphone')} style={{ minHeight: 44, justifyContent: 'center', marginTop: 8 }}>
            <T size={13} weight="medium" tone="soft">Use Gloam on the web? Add this phone</T>
          </Press>
        ) : null}
      </Animated.ScrollView>
      {pullRefresh.indicator}
      <HomeHeader y={pullRefresh.y} value={canUse ? total : null} sealed={sealed} onTop={() => scrollRef.current?.scrollTo({ y: 0, animated: true })} />
      </View>

      {open === 'send' || open === 'cashout' ? (
        <SendFlow
          mode={open}
          onClose={() => setOpen(null)}
          onAdd={() => {
            handOff();
            setOpen('add');
          }}
          onMove={() => {
            handOff();
            setOpen('move');
          }}
          onDone={record}
          onReceipt={(m) => {
            handOff();
            openReceipt(m);
          }}
        />
      ) : null}
      {open === 'receive' ? (
        <ReceiveFlow
          onClose={() => setOpen(null)}
          onAdd={() => {
            handOff();
            setOpen('add');
          }}
          onClaim={() => {
            handOff();
            setOpen('claim');
          }}
        />
      ) : null}
      {open === 'add' ? (
        <AddFlow
          onClose={() => setOpen(null)}
          onAddPhone={
            auth.live
              ? () => {
                  handOff();
                  setOpen('addphone');
                }
              : undefined
          }
        />
      ) : null}
      {open === 'claim' ? <ClaimFlow onClose={() => setOpen(null)} /> : null}
      {fromLink?.kind === 'request' ? (
        <SendFlow
          key={fromLink.text}
          mode="send"
          start={fromLink.text}
          onClose={() => takeIncoming()}
          onDone={record}
          onReceipt={(m) => {
            takeIncoming();
            handOff();
            openReceipt(m);
          }}
        />
      ) : null}
      {fromLink?.kind === 'approve' ? <PayrollApprove key={fromLink.text} link={fromLink.text} onClose={() => takeIncoming()} /> : null}
      {fromLink?.kind === 'approval' ? <PayrollPage key={fromLink.text} sealed={sealed} answer={fromLink.text} onClose={() => takeIncoming()} /> : null}
      {fromLink?.kind === 'claim' ? <ClaimFlow key={fromLink.text} start={fromLink.text} onClose={() => takeIncoming()} /> : null}
      {open === 'swap' ? <SwapFlow onClose={() => setOpen(null)} /> : null}
      {open === 'prove' ? <ProveFundsFlow onClose={() => setOpen(null)} /> : null}
      {open === 'move' ? <MoveFlow onClose={() => setOpen(null)} /> : null}
      {open === 'cash' ? (
        <CashPage
          sealed={sealed}
          onSeal={session.setHidden}
          network={net === ALL ? undefined : net}
          onNetwork={() => {
            handOff();
            setOpen('network');
          }}
          onClose={() => setOpen(null)}
          onAdd={
            chainView
              ? undefined
              : () => {
                  handOff();
                  setOpen('add');
                }
          }
          onCashOut={() => {
            handOff();
            startMove('cashout');
          }}
          onSwap={() => {
            handOff();
            setOpen('swap');
          }}
          onProve={() => {
            handOff();
            setOpen('prove');
          }}
          onMove={() => {
            handOff();
            setOpen('move');
          }}
        />
      ) : null}
      {open === 'walletname' ? <WalletNameTray onClose={() => setOpen(null)} /> : null}
      {open === 'earn' ? <EarnPage rate={rate} cash={cash.usd} sealed={sealed} onClose={() => setOpen(null)} /> : null}
      {open === 'invest' ? (
        <InvestPage
          sealed={sealed}
          onSeal={session.setHidden}
          network={net === ALL ? undefined : net}
          onClose={() => setOpen(null)}
          onSend={() => {
            handOff();
            startMove('send');
          }}
          onAdd={() => {
            handOff();
            setOpen('add');
          }}
        />
      ) : null}
      {open === 'payroll' ? (
        <PayrollPage
          sealed={sealed}
          onClose={() => setOpen(null)}
          onAdd={() => {
            handOff();
            setOpen('add');
          }}
        />
      ) : null}
      {open === 'backup' ? <BackupTray onClose={() => setOpen(null)} /> : null}
      {open === 'pair' && <PairTray onClose={() => setOpen(null)} />}
      {open === 'webbackup' ? <WebBackupTray key={auth.address} onClose={() => setOpen(null)} onSnapshot={() => setOpen('snapshot')} onAddPhone={() => setOpen('addphone')} /> : null}
      {open === 'livebackup' ? <LiveBackupTray onClose={() => setOpen(null)} /> : null}
      {open === 'start' ? <LiveBackupTray start onClose={() => setOpen(null)} onAddPhone={() => setOpen('addphone')} /> : null}
      {open === 'addphone' ? <AddPhoneTray key={auth.address} onClose={() => setOpen(null)} /> : null}
      {open === 'chains' ? <ChainsTray onClose={() => setOpen(null)} onAddPhone={auth.live ? () => setOpen('addphone') : undefined} /> : null}
      {open === 'chainreceive' && receiveOn.length ? <ChainReceiveFlow accounts={receiveOn} onClose={() => setOpen(null)} /> : null}
      {open === 'chainmove' && chainMove ? <ChainSendFlow account={chainMove.account} mode={chainMove.mode} onClose={() => setOpen(null)} /> : null}
      {open === 'chainadd' && adding ? <ChainAddFlow account={adding} onClose={() => setOpen(null)} /> : null}
      {open === 'receipt' && receipt ? <ReceiptTray move={receipt} sealed={sealed} onClose={() => setOpen(null)} /> : null}
      {open === 'network' ? (
        <NetworkTray
          balances={canUse ? undefined : {}}
          value={net}
          sealed={sealed}
          // Opened from Cash, so it goes back there: with the network that was picked, or as it was.
          onClose={() => {
            handOff();
            setOpen('cash');
          }}
          onPick={(n) => {
            session.setView(n);
            handOff();
            setOpen('cash');
          }}
        />
      ) : null}

    </View>
  );
}
