import { usePhone } from '@/components/PhoneLink';
import { PairTray } from '@/components/PairedHome';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { BIO_NAME, SELLS_NAMES } from '@/data/platform';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AvatarCarousel } from '@/components/AvatarCarousel';
import { useBarSpace } from '@/components/TabBar';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { Lead } from '@/components/Lead';
import { LookCards } from '@/components/LookCards';
import { Press } from '@/components/Press';
import { Segmented } from '@/components/Segmented';
import { SettingRow } from '@/components/SettingRow';
import { T } from '@/components/T';
import { Toggle } from '@/components/Toggle';
import { handOff, Tray } from '@/components/Tray';
import { FEMALE, MALE, shuffled } from '@/data/avatars';
import { useIdentity } from '@/money/addresses';
import { BackupTray, Words } from '@/flows/BackupTray';
import { WebBackupTray } from '@/flows/WebBackupTray';
import { LiveBackupTray } from '@/flows/LiveBackupTray';
import { AddPhoneTray } from '@/flows/AddPhoneTray';
import { ChainsTray } from '@/flows/ChainsTray';
import { chainList, chainNamed } from '@/money/chains/assets';
import { useChains } from '@/money/chains/ChainsProvider';
import { DeleteAccountTray } from '@/flows/DeleteAccountTray';
import { Avatar } from '@/flows/SendFlow';
import { PeopleTray } from '@/flows/PeopleTray';
import { usePeople } from '@/people';
import { homeNetworkNamed } from '@/data/networks';
import { NetworkList } from '@/flows/NetworkTray';
import { useAuth } from '@/auth/Auth';
import { openPage } from '@/links/page';
import { useSession, type Prefs } from '@/session';
import { buildLabel } from '@/data/build';
import { WEB_TOOLS } from '@/data/flags';
import { MONEY_LIVE, MONEY_SEND_LIVE, PREVIEW_MONEY } from '@/data/mode';
import { useMoney } from '@/money/MoneyProvider';
import { NameFlow } from '@/flows/NameFlow';
import { NAME_CLAIMS_OPEN } from '@/money/nameClaim';
import { SwapFlow } from '@/flows/SwapFlow';
import { WalletNameTray } from '@/flows/WalletNameTray';
import { WhatShowsTray } from '@/flows/WhatShowsTray';
import { allowNotifications, notificationsAllowed } from '@/notify';
import { confirmWithBiometrics } from '@/security/biometrics';
import { MARGIN, usePalette, useTheme, type Appearance } from '@/theme';

type Open = null | 'recovery' | 'security' | 'networks' | 'notify' | 'help' | 'walletname' | 'look' | 'shows' | 'chains' | 'pair' | 'webbackup' | 'backup' | 'livebackup' | 'addphone' | 'phrase' | 'face' | 'signout' | 'delete' | 'people' | 'name' | 'swap';

const LOCK: { value: Prefs['autoLock']; label: string; said: string }[] = [
  { value: 'now', label: 'At once', said: 'locks at once' },
  { value: '1m', label: '1 minute', said: 'locks after 1 minute' },
  { value: '5m', label: '5 minutes', said: 'locks after 5 minutes' },
];

const LOOK: Record<Appearance, string> = { system: 'Matches your phone', light: 'Always light', dark: 'Always dark' };

/** You: who you are here, then one row per thing you can change, saying how it stands now. */
export default function Settings({ start = null }: { /** Opens on one of its pages (dev-home). */ start?: Open }) {
  const phone = usePhone();
  const barSpace = useBarSpace();
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const { appearance, setAppearance } = useTheme();
  const s = useSession();
  const who = useIdentity();
  const web = phone?.selected === true;
  const auth = useAuth();
  const [open, setOpen] = useState<Open>(start);
  const [copied, setCopied] = useState(false);
  const people = usePeople();
  const money = useMoney();
  const chains = useChains();
  // Accounts on Solana, Starknet and Stellar (once it is open) are opened in the phone app's own engine (money/chains), beside a ready wallet.
  const liveChains = MONEY_LIVE && Platform.OS !== 'web' && money.status === 'ready';
  // With real money on and no @name yet: claim one here, paid privately (not in the store apps, see SELLS_NAMES).
  // Paused while balances move to the post-quantum vaults, as on gloam.trade (money/nameClaim NAME_CLAIMS_OPEN).
  const canClaim = NAME_CLAIMS_OPEN && SELLS_NAMES && MONEY_LIVE && money.status === 'ready' && !money.name && Boolean(money.planName);

  // If the phone has turned Gloam's notifications off, the switch says so.
  useEffect(() => {
    if (!s.prefs.notify) return;
    notificationsAllowed().then((ok) => {
      if (!ok && Platform.OS !== 'web') s.setPref('notify', false);
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(t);
  }, [copied]);

  const stellarTest = process.env.EXPO_PUBLIC_STELLAR_TESTNET === '1';
  const canSecure = MONEY_SEND_LIVE && money.status === 'ready' && !money.error;
  const saved = people.saved.length + people.wallets.length;
  const nameless = !web && !who.name && !PREVIEW_MONEY && Boolean(who.tag);
  const lock = LOCK.find((l) => l.value === s.prefs.autoLock)?.said ?? '';
  // Less locked than it is: asked of whoever holds the phone, or an unlocked one in the wrong hands could drop the lock first.
  const loosen = async (reason: string, apply: () => void) => {
    if (!s.prefs.faceId || (await confirmWithBiometrics(reason))) apply();
  };
  const recovery = !auth.live
    ? s.backedUp
      ? 'Backed up'
      : 'Not backed up yet'
    : money.status === 'nobackup'
      ? money.moved
        ? 'Your wallet is on gloam.trade'
        : 'Not on this phone yet'
      : money.error
        ? "Couldn't check just now"
        : money.status !== 'ready'
          ? 'Opening your wallet'
          : money.joined
            ? 'The same wallet as gloam.trade'
            : 'Backed up';
  // From one page to the next: the first leaves on the spot, so it reads as one.
  const go = (next: Open) => {
    handOff();
    setOpen(next);
  };

  return (
    <View style={{ flex: 1, backgroundColor: p.bg }}>
      <ScrollView contentContainerStyle={{ paddingTop: insets.top + 10, paddingBottom: barSpace, paddingHorizontal: 22 }} showsVerticalScrollIndicator={false}>
        <View style={{ flexDirection: 'row', marginTop: 14 }}>
          <Press haptic="select" onPress={() => setOpen('face')} accessibilityLabel="Change your face">
            <Avatar name={nameless ? s.prefs.walletName : who.seed} size={88} source={s.avatar ?? undefined} />
            <View style={{ position: 'absolute', right: -2, bottom: -2, width: 30, height: 30, borderRadius: 15, backgroundColor: p.bg, alignItems: 'center', justifyContent: 'center' }}>
              <View style={{ width: 26, height: 26, borderRadius: 13, backgroundColor: p.ink, alignItems: 'center', justifyContent: 'center' }}>
                <Icon name="exchange" size={14} color={p.onInk} />
              </View>
            </View>
          </Press>
        </View>
        {nameless ? (
          <Press haptic="select" scaleTo={0.985} onPress={() => setOpen('walletname')} accessibilityLabel={`${s.prefs.walletName}, your wallet`} accessibilityHint="Changes its name" style={{ alignSelf: 'flex-start', marginTop: 18 }}>
            <T size={32} weight="medium" tight numberOfLines={1} adjustsFontSizeToFit>
              {s.prefs.walletName}
            </T>
          </Press>
        ) : (
          <T size={32} weight="medium" tight numberOfLines={1} adjustsFontSizeToFit style={{ marginTop: 18 }}>
            {web ? 'Paired wallet' : who.label}
          </T>
        )}
        {web ? (
          <T size={14} tone="soft" style={{ marginTop: 4 }}>
            Read only
          </T>
        ) : PREVIEW_MONEY || !who.tag ? null : (
          <Press
            haptic="select"
            hitSlop={8}
            onPress={async () => {
              await Clipboard.setStringAsync(who.tag ?? '');
              Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
              setCopied(true);
            }}
            accessibilityLabel={copied ? 'Copied' : 'Copy your private address'}
            style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32 }}>
            <T size={14} tone="soft">
              {copied ? 'Copied' : `${(who.tag ?? '').slice(0, 10)}…${(who.tag ?? '').slice(-6)}`}
            </T>
            <Icon name={copied ? 'check' : 'copy'} size={14} color={p.textSoft} />
          </Press>
        )}

        <View style={{ marginTop: 20 }}>
          {!web && canClaim ? <SettingRow first title="Get your @name" sub="People pay you by it, not by an address" onPress={() => setOpen('name')} /> : null}
          <SettingRow first={web || !canClaim} title={web ? 'Phone wallet recovery' : 'Recovery'} sub={recovery} onPress={() => setOpen('recovery')} />
          <SettingRow title="Security" sub={s.prefs.faceId ? `${BIO_NAME}, ${lock}` : `${BIO_NAME} is off`} onPress={() => setOpen('security')} />
          <SettingRow title="People" sub={saved ? `${saved} saved` : 'Nobody saved yet'} onPress={() => setOpen('people')} />
          <SettingRow title="Networks" sub={`${homeNetworkNamed(s.prefs.defaultNetwork).name} first`} onPress={() => setOpen('networks')} />
          {/* With real money the wallet itself comes over (Add this phone), so a new read-only link has nothing to show: only one made before is here, to end it. */}
          {phone && (!MONEY_LIVE || phone.linked || phone.pending) ? <SettingRow title="Wallet connection" sub={MONEY_LIVE ? 'An older read-only link' : web ? 'Paired' : phone.linked ? 'Show paired wallet' : phone.pending ? 'Finish pairing' : 'Pair this phone'} onPress={() => setOpen('pair')} /> : null}
          <SettingRow title="Notifications" sub={s.prefs.notify ? 'When money lands' : 'Off'} onPress={() => setOpen('notify')} />
          <SettingRow title="What others see" sub="For every kind of payment" onPress={() => setOpen('shows')} />
          <SettingRow title="Appearance" sub={LOOK[appearance]} onPress={() => setOpen('look')} />
          <SettingRow title="Help" sub="Guides, terms and privacy" onPress={() => setOpen('help')} />
          <SettingRow title="Sign out" onPress={() => setOpen('signout')} right={<View />} />
        </View>

        {!auth.live || auth.deleteAccount ? (
          <Press haptic="select" onPress={() => setOpen('delete')} style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', marginTop: 4 }}>
            <T size={14} weight="medium" tone="danger">
              Delete account
            </T>
          </Press>
        ) : null}
        <T size={13} tone="soft" style={{ marginTop: 10 }}>
          {buildLabel()}
        </T>
      </ScrollView>

      {open === 'recovery' ? (
        <Tray page title={web ? 'Phone wallet recovery' : 'Recovery'} stepKey="recovery" onClose={() => setOpen(null)}>
          {auth.live ? (
            money.status === 'nobackup' ? (
              <>
                <Lead title={'Bring your\nwallet here'} sub={money.moved ? 'Your wallet is on gloam.trade. Add this phone to bring it here.' : 'Already use Gloam on the web? Add this phone to bring that wallet here.'} />
                <SettingRow first title="Add this phone" sub="With a code from gloam.trade" onPress={() => go('addphone')} />
                {!money.moved ? <SettingRow title="Open backup" sub="If you backed up before" onPress={() => go('livebackup')} /> : null}
              </>
            ) : (
              <>
                <Lead
                  title={'Lose the phone,\nkeep the money'}
                  sub={
                    money.joined
                      ? 'The same wallet as gloam.trade. Both stay in sync.'
                      : money.backupKey === 'passkey'
                        ? 'Your sign-in brings your wallet back, and your passkey brings your private balance.'
                        : money.backupKey === 'signature'
                          ? 'Signing in brings everything back. Your sign-in service, and Gloam through it, could also open this backup.'
                          : 'Your sign-in brings your wallet back on any phone.'
                  }
                />
                {/* Also once joined: adding again brings the Solana and Starknet accounts gloam.trade has open. */}
                <SettingRow first title="Add this phone" sub="Brings what you have on gloam.trade" onPress={() => go('addphone')} />
                {money.backupKey === 'signature' && !money.joined && !money.passkeyBackup ? null : money.backupKey === 'signature' && !money.joined ? (
                  <SettingRow title="Passkey backup" sub="Only you can open it" onPress={() => go('webbackup')} />
                ) : (
                  <SettingRow title="Backup" sub={recovery} right={money.status === 'ready' && !money.error ? <Done /> : undefined} />
                )}
              </>
            )
          ) : (
            <>
              <Lead title={'Lose the phone,\nkeep the money'} sub={s.backedUp ? 'A lost phone loses nothing.' : 'Takes a few seconds, so a lost phone loses nothing.'} />
              <SettingRow first title="Backup" sub={s.backedUp ? 'Backed up' : 'Not yet'} right={s.backedUp ? <Done /> : undefined} onPress={s.backedUp ? undefined : () => go('backup')} />
              <SettingRow title="Recovery phrase" sub="Your 12 words" onPress={() => go('phrase')} />
            </>
          )}
        </Tray>
      ) : null}
      {open === 'security' ? (
        <Tray page title="Security" stepKey="security" onClose={() => setOpen(null)}>
          <Lead title={s.prefs.faceId ? 'Locked when\nyou leave' : 'Open to anyone\nholding this phone'} />
          <SettingRow first title={BIO_NAME} sub="To open the app, and for every send" right={<Toggle label={BIO_NAME} value={s.prefs.faceId} onChange={(v) => void (v ? s.setPref('faceId', v) : loosen(`Turn off ${BIO_NAME}`, () => s.setPref('faceId', v)))} />} />
          {s.prefs.faceId ? (
            <View style={{ paddingBottom: 16, gap: 10 }}>
              <T size={13} tone="soft">
                Lock again when you leave
              </T>
              <Segmented value={s.prefs.autoLock} options={LOCK} onChange={(v) => void (LOCK.findIndex((l) => l.value === v) > LOCK.findIndex((l) => l.value === s.prefs.autoLock) ? loosen('Lock later when you leave', () => s.setPref('autoLock', v)) : s.setPref('autoLock', v))} />
            </View>
          ) : null}
          <SettingRow title="Hide amounts on open" sub="The glass is closed when you come in" right={<Toggle label="Hide amounts on open" value={s.prefs.hideOnOpen} onChange={(v) => s.setPref('hideOnOpen', v)} />} />
          {canSecure ? (
            <SettingRow
              title={web ? 'Auto-secure payments to this phone' : 'Auto-secure payments'}
              sub="While the app is open, it secures payments and collects refunds for you. It turns off when you sign out or restart the app."
              right={<Toggle label="Auto-secure payments" value={money.autoReceive} onChange={money.setAutoReceive} />}
            />
          ) : null}
        </Tray>
      ) : null}
      {open === 'networks' ? (
        <Tray page title="Networks" stepKey="networks" onClose={() => setOpen(null)}>
          <Lead title={'Which one\ncomes first?'} sub="Receive and Add money open on it. You can change it there each time." />
          <NetworkList value={homeNetworkNamed(s.prefs.defaultNetwork).name} onPick={(n) => s.setPref('defaultNetwork', n)} />
          {liveChains || stellarTest ? (
            <View style={{ marginTop: 26 }}>
              {liveChains ? <SettingRow first title={`${chainList(chains.open)} accounts`} sub={chains.accounts.length ? `${chains.accounts.length} open on this phone` : 'None open on this phone'} onPress={() => go('chains')} /> : null}
              {stellarTest ? <SettingRow first={!liveChains} title="Stellar wallet" sub="Test network" onPress={() => router.push('/stellar')} /> : null}
            </View>
          ) : null}
        </Tray>
      ) : null}
      {open === 'notify' ? (
        <Tray page title="Notifications" stepKey="notify" onClose={() => setOpen(null)}>
          <Lead title={'Know when\nmoney lands'} sub="We never say how much." />
          <SettingRow
            first
            title="Payments in"
            sub="When someone pays you"
            right={
              <Toggle
                label="Payment notifications"
                value={s.prefs.notify}
                onChange={async (v) => {
                  // Turning it on asks the phone; if the phone says no, it stays off.
                  if (v && Platform.OS !== 'web' && !(await allowNotifications())) return;
                  s.setPref('notify', v);
                }}
              />
            }
          />
          {Platform.OS === 'ios' ? <SettingRow title="Live Activities" sub="A payment on its way, on your lock screen" onPress={() => router.push('/live')} /> : null}
        </Tray>
      ) : null}
      {open === 'help' ? (
        <Tray page title="Help" stepKey="help" onClose={() => setOpen(null)}>
          <View style={{ paddingTop: 8 }}>
            <SettingRow first away title="Guides" sub="How each part works" onPress={() => void openPage('https://www.gloam.trade/docs')} />
            <SettingRow away title="Terms" onPress={() => void openPage('https://www.gloam.trade/terms')} />
            <SettingRow away title="Privacy" onPress={() => void openPage('https://www.gloam.trade/privacy')} />
          </View>
        </Tray>
      ) : null}
      {open === 'walletname' ? <WalletNameTray onClose={() => setOpen(null)} /> : null}
      {open === 'backup' ? <BackupTray onClose={() => setOpen(null)} /> : null}
      {open === 'pair' && <PairTray onClose={() => setOpen(null)} />}
      {open === 'webbackup' ? <WebBackupTray key={auth.address} onClose={() => setOpen(null)} onAddPhone={() => setOpen('addphone')} /> : null}
      {open === 'livebackup' ? <LiveBackupTray onClose={() => setOpen(null)} /> : null}
      {open === 'addphone' ? <AddPhoneTray key={auth.address} onClose={() => setOpen(null)} /> : null}
      {open === 'phrase' ? <PhraseTray faceId={s.prefs.faceId} onClose={() => setOpen(null)} /> : null}
      {open === 'face' ? <FaceTray onClose={() => setOpen(null)} /> : null}
      {open === 'people' ? <PeopleTray onClose={() => setOpen(null)} /> : null}
      {open === 'delete' ? <DeleteAccountTray onClose={() => setOpen(null)} /> : null}
      {open === 'chains' ? <ChainsTray onClose={() => setOpen(null)} onAddPhone={auth.live ? () => setOpen('addphone') : undefined} /> : null}
      {open === 'name' ? (
        <NameFlow
          onClose={() => setOpen(null)}
          onSwap={
            WEB_TOOLS
              ? () => {
                  handOff();
                  setOpen('swap');
                }
              : undefined
          }
        />
      ) : null}
      {open === 'swap' ? <SwapFlow onClose={() => setOpen(null)} /> : null}
      {open === 'shows' ? <WhatShowsTray start={chainNamed(s.view) ?? 'vaults'} onClose={() => setOpen(null)} /> : null}
      {open === 'look' ? (
        <Tray page title="Appearance" stepKey="look" onClose={() => setOpen(null)}>
          <Lead title={'Light, dark,\nor both'} />
          <LookCards value={appearance} onPick={setAppearance} />
        </Tray>
      ) : null}
      {open === 'signout' ? (
        <Tray title="Sign out" stepKey="signout" onClose={() => setOpen(null)}>
          <View style={{ paddingTop: 6, gap: 18 }}>
            <T size={14} tone="soft">
              {s.backedUp || auth.live
                ? 'Your money stays yours. Sign back in the same way you signed up.'
                : "You haven't backed up. Without a backup this wallet can't come back on any phone."}
            </T>
            {s.backedUp || auth.live ? null : <Button label="Back up first" large onPress={() => go('backup')} />}
            <Button
              label={s.backedUp || auth.live ? 'Sign out' : 'Sign out anyway'}
              kind={s.backedUp || auth.live ? 'primary' : 'quiet'}
              large
              onPress={() => {
                setOpen(null);
                phone?.cancel();
                auth.signOut().catch(() => {});
                s.signOut();
                router.replace('/welcome');
              }}
            />
          </View>
        </Tray>
      ) : null}
    </View>
  );
}

function Done() {
  const p = usePalette();
  return (
    <View style={{ width: 22, height: 22, borderRadius: 11, backgroundColor: p.seal, alignItems: 'center', justifyContent: 'center' }} accessibilityLabel="On">
      <Icon name="check" size={13} color="#FFFFFF" />
    </View>
  );
}

/** Shows the words only after a deliberate tap (and Face ID, when it's on). */
function PhraseTray({ faceId, onClose }: { faceId: boolean; onClose: () => void }) {
  const [shown, setShown] = useState(false);
  if (shown) {
    return (
      <Tray page title="Recovery phrase" stepKey="words" onClose={onClose} footer={<Button label="Hide" kind="secondary" large onPress={onClose} />}>
        <Words />
      </Tray>
    );
  }
  return (
    <Tray
      page
      title="Recovery phrase"
      stepKey="ask"
      onClose={onClose}
      footer={
        <Button
          label={faceId ? `Show with ${BIO_NAME}` : 'Show my words'}
          large
          onPress={async () => {
            if (faceId && !(await confirmWithBiometrics('Show your recovery phrase'))) return;
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            setShown(true);
          }}
        />
      }>
      <Lead title={'Is anyone\nlooking?'} sub="Anyone who sees these words can take your money. Never type them into a website." />
    </Tray>
  );
}

/** Pick a different face, the same swipe as at sign-up. */
function FaceTray({ onClose }: { onClose: () => void }) {
  const { avatar, setAvatar } = useSession();
  const { address } = useAuth();
  const startMale = avatar === null || MALE.includes(avatar);
  const [gender, setGender] = useState<'male' | 'female'>(startMale ? 'male' : 'female');
  const [deal, setDeal] = useState(0);
  const [lineup, setLineup] = useState<number[]>(() => {
    const pool = startMale ? MALE : FEMALE;
    return avatar !== null && pool.includes(avatar) ? [avatar, ...shuffled(pool.filter((a) => a !== avatar))] : shuffled(pool);
  });
  const [face, setFace] = useState<number>(lineup[0]);
  return (
    <Tray
      page
      title="Your face"
      stepKey="face"
      onClose={onClose}
      footer={
        <Button
          label="Use this"
          large
          onPress={() => {
            setAvatar(face, address);
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
            onClose();
          }}
        />
      }>
      <View style={{ paddingTop: 14 }}>
        <Segmented<'male' | 'female'>
          value={gender}
          onChange={(g) => {
            setGender(g);
            const next = shuffled(g === 'male' ? MALE : FEMALE);
            setLineup(next);
            setFace(next[0]);
            setDeal((d) => d + 1);
          }}
          options={[
            { value: 'male', label: 'Male' },
            { value: 'female', label: 'Female' },
          ]}
        />
        <Animated.View key={`${gender}-${deal}`} entering={FadeIn.duration(320)} style={{ marginTop: 56, marginHorizontal: -MARGIN }}>
          <AvatarCarousel faces={lineup} onChange={setFace} />
        </Animated.View>
      </View>
    </Tray>
  );
}
