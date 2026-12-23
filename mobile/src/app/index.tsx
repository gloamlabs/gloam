import { usePhone } from '@/components/PhoneLink';
import { PairedHome, PairTray } from '@/components/PairedHome';
import * as Haptics from 'expo-haptics';
import { Redirect } from 'expo-router';
import { useEffect, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';
import Animated, { FadeIn, FadeInDown, LinearTransition, useAnimatedRef } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { Amount, SmallAmount, spokenAmount } from '@/components/Amount';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Orbit, Skeleton, SkeletonRows } from '@/components/Loaders';
import { Press } from '@/components/Press';
import { usePullRefresh } from '@/components/PullRefresh';
import { T } from '@/components/T';
import { goTab } from '@/components/TabBar';
import { Glow } from '@/components/Glow';
import { HomeHeader } from '@/components/HomeHeader';
import type { Move } from '@/data/mock';
import { useIdentity } from '@/money/addresses';
import { useActivity } from '@/activity';
import { useAuth } from '@/auth/Auth';
import { MoveRow, spokenMove } from '@/components/MoveRow';
import { ReceiptTray } from '@/flows/ReceiptTray';
import { BackupTray } from '@/flows/BackupTray';
import { WebBackupTray } from '@/flows/WebBackupTray';
import { LiveBackupTray } from '@/flows/LiveBackupTray';
import { AddPhoneTray } from '@/flows/AddPhoneTray';
import { useMoney } from '@/money/MoneyProvider';
import type { PaymentRunView } from '@/money/multiSend';
import { Image } from 'expo-image';

import { COIN_NETWORK, NETWORKS } from '@/data/networks';
import { AddFlow } from '@/flows/AddFlow';
import { ALL, NetworkStack, NetworkTray } from '@/flows/NetworkTray';
import { SavedHome } from '@/components/SavedHome';
import { MONEY_LIVE, MONEY_SEND_LIVE, PREVIEW_MONEY } from '@/data/mode';
import { takeIncoming, useIncoming } from '@/links/opened';
import { BalanceTray } from '@/flows/BalanceTray';
import { ChainReceiveFlow } from '@/flows/ChainReceiveFlow';
import { ChainAddFlow } from '@/flows/ChainAddFlow';
import { ChainSendFlow, type ChainSendMode } from '@/flows/ChainSendFlow';
import { ChainsTray } from '@/flows/ChainsTray';
import { CHAIN_ASSETS } from '@/money/chains/assets';
import { useChains, type ChainAccount } from '@/money/chains/ChainsProvider';
import { unitsText } from '@/money/chains/rules';
import { MoveFlow } from '@/flows/MoveFlow';
import { handOff } from '@/components/Tray';
import { ClaimFlow } from '@/flows/ClaimFlow';
import { ReceiveFlow } from '@/flows/ReceiveFlow';
import { SwapFlow } from '@/flows/SwapFlow';
import { ProveFundsFlow } from '@/flows/ProveFundsFlow';
import { Avatar, SendFlow } from '@/flows/SendFlow';
import { useSession } from '@/session';
import { ease, usePalette } from '@/theme';

type Open = null | 'pair' | 'webbackup' | 'snapshot' | 'send' | 'receive' | 'add' | 'balance' | 'cashout' | 'backup' | 'livebackup' | 'start' | 'addphone' | 'network' | 'receipt' | 'claim' | 'swap' | 'prove' | 'move' | 'chains' | 'chainmove' | 'chainreceive' | 'chainadd';

/** Home keeps the last few; the rest live in History. */
const RECENT = 5;

export default function Home() {
  const phone = usePhone();
  const p = usePalette();
  const stack = useWindowDimensions().fontScale >= 1.3;
  const insets = useSafeAreaInsets();
  const pullRefresh = usePullRefresh(insets.top + 10);
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const session = useSession();
  const who = useIdentity();
  const [open, setOpen] = useState<Open>(null);
  const sealed = session.hidden;
  const { moves, record, balanceOn } = useActivity();
  const auth = useAuth();
  const money = useMoney();
  const [receipt, setReceipt] = useState<Move | null>(null);
  // Kept in the session, so it holds across tabs and Receive, Add and Send start on it.
  const net = session.view;
  const chains = useChains();
  // Home on Solana or Starknet: Send and Cash out go from that chain's account, never from a vault elsewhere.
  const chainView = net === 'Solana' ? 'solana' : net === 'Starknet' ? 'starknet' : null;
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
  // USDC that reached a Starknet account's own address (from an exchange or a wallet) and isn't private yet.
  const waitingOn = chainView === 'starknet' ? chainHere.find((a) => Object.values(a.waiting ?? {}).some((u) => u > 0n)) : undefined;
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
  const fromLink = canUse && MONEY_LIVE && session.onboarded && open === null ? incoming : null;
  // The real wallet wins: the old read-only pairing never sits in front of it. With the wallet here
  // (joined, or its backup opened) or none yet (Home offers Add this phone), it stops being picked.
  const native = MONEY_LIVE && (!!money.joined || money.status === 'ready' || money.status === 'nobackup');
  // A phone wallet with nothing in it yet: someone new here, or someone whose wallet is on gloam.trade.
  // Home leads with Add this phone for them instead of a small link.
  const empty = MONEY_LIVE && money.status === 'ready' && balanceOn(ALL) === 0 && moves.length === 0;
  const unpick = phone?.selected && native ? phone.choose : null;
  useEffect(() => {
    if (unpick) unpick(false);
  }, [unpick]);

  if (!session.onboarded) return <Redirect href="/welcome" />;

  // Builds with real money never show the read-only view: the wallet itself comes over with Add this phone.
  if (phone?.selected && !MONEY_LIVE && open === 'pair') setOpen(null);
  if (phone?.selected && !MONEY_LIVE && (!open || open === 'pair')) return <PairedHome />;
  if (PREVIEW_MONEY || open === 'snapshot') {
    return <SavedHome key={auth.address ?? 'signed-out'} onClose={PREVIEW_MONEY ? undefined : () => setOpen(null)} />;
  }

  return (
    <View style={{ flex: 1, backgroundColor: p.bg }}>
      <Glow height={520} />
      <Animated.ScrollView ref={scrollRef} {...pullRefresh.scroll} contentContainerStyle={{ paddingTop: insets.top + 10, paddingBottom: 140, paddingHorizontal: 22 }} showsVerticalScrollIndicator={false}>
        {pullRefresh.spacer}
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 44 }}>
          <Press
            haptic="select"
            onPress={() => setOpen('network')}
            accessibilityLabel={`Network: ${net}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8, height: 40, paddingLeft: 8, paddingRight: 12, borderRadius: 20, backgroundColor: p.surface }}>
            <View>{chosen ? <Image source={chosen.logo} style={{ width: 24, height: 24, borderRadius: 7 }} /> : <NetworkStack size={22} />}</View>
            <T size={14} weight="medium">
              {net}
            </T>
            <View style={{ transform: [{ rotate: '90deg' }] }}>
              <Icon name="chevron" size={14} color={p.textSoft} />
            </View>
          </Press>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Press
              haptic="select"
              onPress={() => session.setHidden(!sealed)}
              hitSlop={4}
              accessibilityLabel={sealed ? 'Show amounts' : 'Hide amounts'}
              style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: p.surface }}>
              <View>
                <Icon name={sealed ? 'eyeOff' : 'eye'} size={20} color={p.text} />
              </View>
            </Press>
            <Press haptic="select" hitSlop={4} onPress={() => goTab('/settings')} accessibilityLabel="Settings">
              <Avatar name={who.seed} size={40} source={session.avatar ?? undefined} />
            </Press>
          </View>
        </View>

        <Press
          haptic="select"
          scaleTo={0.985}
          onPress={() => canUse ? setOpen('balance') : missing ? setOpen(money.moved ? 'addphone' : 'start') : money.refresh()}
          accessibilityLabel={available ? `Private balance, ${spokenAmount(shown, sealed)}${stale ? ', last update' : ''}` : label}
          accessibilityHint={canUse ? 'Shows your coins' : missing ? (money.moved ? 'Adds this phone' : 'Sets up your private balance') : 'Refresh balance'}
          // Hold the number to hide or show it, the way you'd cover a screen in a queue.
          onLongPress={available ? () => { void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); session.setHidden(!sealed); } : undefined}
          delayLongPress={350}
          accessibilityActions={available ? [{ name: 'longpress', label: sealed ? 'Show balance' : 'Hide balance' }] : undefined}
          onAccessibilityAction={(e) => { if (e.nativeEvent.actionName === 'longpress') session.setHidden(!sealed); }}
          style={{ marginTop: 44 }}>
          {/* The label leads to the coins behind the number, so it carries the chevron, not a status dot. */}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <T size={14} tone="soft">
              Private balance
            </T>
            <Icon name="chevron" size={14} color={p.textSoft} />
          </View>
          <View style={{ marginTop: 10, minHeight: 56, justifyContent: 'center' }}>
            {available ? <Amount key={`${sealed ? 's' : 'o'}-${net}`} value={shown} size={48} sealed={sealed} /> : pending ? <Skeleton width={196} height={44} radius={12} style={{ marginVertical: 6 }} /> : <T size={28} weight="medium">{label}</T>}
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', columnGap: 12, rowGap: 4, marginTop: 6 }}>
            <T size={14} tone="faint">{who.label}</T>
          </View>
        </Press>

        {inflight.length > 0 ? (
          <Animated.View entering={FadeInDown.delay(120)} style={{ marginTop: 16, alignSelf: 'flex-start', maxWidth: '100%' }}>
            <Press
              haptic="select"
              scaleTo={0.97}
              onPress={() => (inflight.length === 1 ? openReceipt(inflight[0]) : goTab('/history'))}
              accessibilityLabel={inflight.length === 1 ? spokenMove(inflight[0], sealed, inflight[0].kind === 'out' ? (inflight[0].eta ?? 'on its way').toLowerCase() : inflight[0].eta ? `arriving, ${inflight[0].eta.toLowerCase()}` : 'arriving') : `${inflight.length} payments on their way`}
              accessibilityHint={inflight.length === 1 ? 'Opens the receipt' : 'Opens your activity'}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, paddingVertical: 6, paddingLeft: 8, paddingRight: 14, borderRadius: 18, backgroundColor: p.surface }}>
              <Orbit size={20} />
              {inflight.length === 1 ? (
                <>
                  {inflight[0].hiddenAmount ? (
                    <T size={14} weight="medium" numberOfLines={1}>{inflight[0].who}</T>
                  ) : (
                    <SmallAmount value={inflight[0].usd} sealed={sealed} sign={inflight[0].kind === 'cashout' || inflight[0].kind === 'out' ? '−' : '+'} />
                  )}
                  <T size={14} tone="soft" numberOfLines={stack ? 2 : 1} style={{ flexShrink: 1 }}>
                    {inflight[0].eta ?? 'On its way'}
                  </T>
                </>
              ) : (
                <T size={14} weight="medium">{`${inflight.length} on their way`}</T>
              )}
            </Press>
          </Animated.View>
        ) : null}
        {waitingOn && waitingAsset ? (
          <Animated.View entering={FadeInDown.delay(120)} style={{ marginTop: inflight.length ? 8 : 16, alignSelf: 'flex-start', maxWidth: '100%' }}>
            <Press
              haptic="select"
              scaleTo={0.97}
              onPress={() => {
                setAdding(waitingOn);
                setOpen('chainadd');
              }}
              accessibilityRole="button"
              accessibilityLabel={`${sealed ? 'Some' : unitsText(waitingOn.waiting?.[waitingAsset.id] ?? 0n, waitingAsset.decimals, waitingAsset.stable)} ${waitingAsset.symbol} on your account, not private yet`}
              accessibilityHint="Add it privately"
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, paddingVertical: 6, paddingHorizontal: 14, borderRadius: 18, backgroundColor: p.surface }}>
              <T size={14} weight="medium" numberOfLines={1}>
                {sealed ? '••••' : `${unitsText(waitingOn.waiting?.[waitingAsset.id] ?? 0n, waitingAsset.decimals, waitingAsset.stable)} ${waitingAsset.symbol}`}
              </T>
              <T size={14} tone="soft" numberOfLines={1} style={{ flexShrink: 1 }}>
                not private yet · Add
              </T>
            </Press>
          </Animated.View>
        ) : null}
        {partway ? (
          <Animated.View entering={FadeInDown.delay(120)} style={{ marginTop: inflight.length || waitingOn ? 8 : 16, alignSelf: 'flex-start', maxWidth: '100%' }}>
            <Press
              haptic="select"
              scaleTo={0.97}
              onPress={() => setOpen('send')}
              accessibilityRole="button"
              accessibilityLabel={`Payment to ${partway.recipient} not finished, ${partway.landed} of ${partway.count} parts sent`}
              accessibilityHint="Opens it to finish"
              style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, paddingVertical: 6, paddingHorizontal: 14, borderRadius: 18, backgroundColor: p.surface }}>
              <T size={14} weight="medium" numberOfLines={1} style={{ flexShrink: 1 }}>
                {unsent.length > 1 ? `${unsent.length} payments` : `Payment to ${partway.recipient}`}
              </T>
              <T size={14} tone="soft" numberOfLines={1}>
                not finished · Finish
              </T>
            </Press>
          </Animated.View>
        ) : null}
        {stale ? (
          <Press onPress={money.refresh} style={{ paddingVertical: 14 }}>
            <T size={15} announce>{available ? 'Showing the last balance. Tap to retry.' : 'Couldn’t refresh. Tap to retry.'}</T>
          </Press>
        ) : null}
        {canUse ? (
          <View style={{ marginTop: 24, gap: 10 }}>
            {MONEY_LIVE && !MONEY_SEND_LIVE ? <T size={14} tone="soft">Preview · Payments won’t be submitted</T> : null}
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Button label="Receive" kind="secondary" flex onPress={startReceive} />
              <Button label="Send" flex onPress={() => startMove('send')} />
            </View>
          </View>
        ) : null}
        {phone && !native && (missing || stale || phone.linked) ? (
          <Press onPress={() => phone.linked ? phone.choose(true) : setOpen('pair')} style={{minHeight:44,justifyContent:'center'}}>
            <T size={15} tone="soft">{phone.linked ? 'Show paired wallet' : phone.pending ? 'Finish pairing' : 'Pair existing wallet'}</T>
          </Press>
        ) : null}
        {canUse && money.backupKey === 'signature' && !money.joined && !empty ? (
          <Press onPress={() => setOpen('addphone')} style={{ minHeight: 44, justifyContent: 'center' }}>
            <T size={15} tone="soft">Use Gloam on the web? Add this phone</T>
          </Press>
        ) : null}
        {auth.live && ((missing && money.moved) || stale) ? (
          // Someone new has nothing to look at yet: the read-only view is for a wallet that lives on gloam.trade.
          <Press onPress={() => setOpen('snapshot')} style={{ minHeight: 44, justifyContent: 'center' }}>
            <T size={15} tone="soft">View a read-only snapshot</T>
          </Press>
        ) : null}

        {canUse && oldVault > 0 ? (
          // Money from before the post-quantum move: counted above, listed apart in the balance, moved here once.
          <Press haptic="select" onPress={() => setOpen('move')} style={{ marginTop: 28, flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: 20, backgroundColor: p.surface }}>
            <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="lock" size={20} color={p.text} />
            </View>
            <View style={{ flex: 1 }}>
              <T size={16} weight="medium">
                {sealed ? 'Some of your balance is in the old vault' : `$${oldVault.toLocaleString('en-US', { maximumFractionDigits: 2 })} is in the old vault`}
              </T>
              <T size={14} tone="soft">
                Move it once to keep using it
              </T>
            </View>
            <Icon name="chevron" size={16} color={p.textFaint} />
          </Press>
        ) : null}

        {missing && !money.moved ? (
          // Someone new: one clear start. The tray points web users to Add this phone before anything is made.
          <Press haptic="select" onPress={() => setOpen('start')} style={{ marginTop: 28, flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: 20, backgroundColor: p.ink }}>
            <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.onInk, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="plus" size={20} color={p.ink} />
            </View>
            <View style={{ flex: 1 }}>
              <T size={16} weight="medium" style={{ color: p.onInk }}>
                Start your private balance
              </T>
              <T size={14} style={{ color: p.onInk, opacity: 0.7 }}>
                Takes a few seconds
              </T>
            </View>
            <Icon name="chevron" size={16} color={p.onInk} />
          </Press>
        ) : null}

        {money.status === 'nobackup' || (canUse && money.backupKey === 'signature' && !money.joined && empty) ? (
          <Press haptic="select" onPress={() => setOpen('addphone')} style={{ marginTop: missing && !money.moved ? 12 : 28, flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: 20, backgroundColor: p.surface }}>
            <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="phone" size={20} color={p.text} />
            </View>
            <View style={{ flex: 1 }}>
              <T size={16} weight="medium">
                Add this phone
              </T>
              <T size={14} tone="soft">
                {money.moved ? 'Your wallet is on gloam.trade' : 'Already on Gloam? Bring that wallet here'}
              </T>
            </View>
            <Icon name="chevron" size={16} color={p.textFaint} />
          </Press>
        ) : null}

        {missing && !money.moved && money.passkeyBackup ? (
          <Press haptic="select" onPress={() => setOpen('livebackup')} style={{ minHeight: 44, justifyContent: 'center', marginTop: 6, alignSelf: 'center' }}>
            <T size={14} tone="soft">Open a passkey backup</T>
          </Press>
        ) : null}

        {!session.backedUp && !auth.live && !(canUse && oldVault > 0) ? (
          <Press haptic="select" onPress={() => setOpen('backup')} style={{ marginTop: 28, flexDirection: 'row', alignItems: 'center', gap: 14, padding: 16, borderRadius: 20, backgroundColor: p.surface }}>
            <View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
              <Icon name="key" size={20} color={p.text} />
            </View>
            <View style={{ flex: 1 }}>
              <T size={16} weight="medium">
                Back up your wallet
              </T>
              <T size={14} tone="soft">
                Takes a few seconds
              </T>
            </View>
            <Icon name="chevron" size={16} color={p.textFaint} />
          </Press>
        ) : null}

        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 34, marginBottom: 6 }}>
          <T size={18} weight="bold">
            Activity
          </T>
          {settled.length > 0 ? (
            <Press haptic="select" onPress={() => goTab('/history')} accessibilityLabel="See all activity" style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingVertical: 6, paddingLeft: 10 }}>
              <T size={14} weight="medium" tone="soft">
                See all
              </T>
              <Icon name="chevron" size={14} color={p.textSoft} />
            </Press>
          ) : null}
        </View>
        {settled.length === 0 && pending ? <SkeletonRows count={3} /> : null}
        {settled.length === 0 && !pending ? (
          <View style={{ alignItems: 'center', paddingVertical: 36, gap: 6 }}>
            <T size={16} weight="medium">
              {missing ? 'Your activity will show here' : stale ? 'Activity unavailable' : 'No payments yet'}
            </T>
            {canUse && <T size={14} tone="soft" style={{ textAlign: 'center' }}>
              {chainView ? `Share your private address to get paid on ${net}.\nOnly you will see it here.` : 'Add money from any wallet or exchange.\nOnly you will see it here.'}
            </T>}
            {canUse && <View style={{ marginTop: 14 }}>
              {chainView ? (
                // Adding on Solana or Starknet goes to that chain's account, never a Base or Ethereum deposit.
                <Button label="Receive" kind="secondary" onPress={startReceive} />
              ) : (
                <Button label="Add money" icon="plus" kind="secondary" onPress={() => setOpen('add')} />
              )}
            </View>}
          </View>
        ) : null}
        <Animated.View layout={LinearTransition.duration(300).easing(ease)}>
          {settled.slice(0, RECENT).map((m) => (
            <Animated.View key={m.id} entering={FadeIn.duration(260)} layout={LinearTransition.duration(300).easing(ease)}>
              <MoveRow move={m} sealed={sealed} onPress={() => openReceipt(m)} />
            </Animated.View>
          ))}
        </Animated.View>
      </Animated.ScrollView>
      {pullRefresh.indicator}
      <HomeHeader y={pullRefresh.y} value={canUse ? shown : null} sealed={sealed} onTop={() => scrollRef.current?.scrollTo({ y: 0, animated: true })} />

      <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 150 }}>
        <Svg width="100%" height="100%">
          <Defs>
            <LinearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor={p.bg} stopOpacity={0} />
              <Stop offset="0.55" stopColor={p.bg} stopOpacity={0.92} />
              <Stop offset="1" stopColor={p.bg} stopOpacity={1} />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#fade)" />
        </Svg>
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
      {open === 'add' ? <AddFlow onClose={() => setOpen(null)} /> : null}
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
      {fromLink?.kind === 'claim' ? <ClaimFlow key={fromLink.text} start={fromLink.text} onClose={() => takeIncoming()} /> : null}
      {open === 'swap' ? <SwapFlow onClose={() => setOpen(null)} /> : null}
      {open === 'prove' ? <ProveFundsFlow onClose={() => setOpen(null)} /> : null}
      {open === 'move' ? <MoveFlow onClose={() => setOpen(null)} /> : null}
      {open === 'balance' ? (
        <BalanceTray
          sealed={sealed}
          network={net === ALL ? undefined : net}
          onClose={() => setOpen(null)}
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
          onClose={() => setOpen(null)}
          onPick={(n) => {
            session.setView(n);
            setOpen(null);
          }}
        />
      ) : null}

    </View>
  );
}
