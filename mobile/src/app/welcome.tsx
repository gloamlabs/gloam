import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Platform, ScrollView, TextInput, useWindowDimensions, View } from 'react-native';
import { PASSKEY_HOME } from '@/data/platform';
import Animated, { FadeIn, FadeInDown } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AvatarCarousel } from '@/components/AvatarCarousel';
import { AppleLogo, GoogleLogo } from '@/components/Brands';
import { Button } from '@/components/Button';
import { FreeInput } from '@/components/FreeInput';
import { Segmented } from '@/components/Segmented';
import { FEMALE, MALE, shuffled } from '@/data/avatars';
import { PRIVATE_NETWORKS } from '@/data/networks';
import { Icon } from '@/components/Icon';
import { EndIcon, EndPage } from '@/components/EndPage';
import { Lead } from '@/components/Lead';
import { Mark } from '@/components/Mark';
import { PasteButton } from '@/components/PasteButton';
import { Press } from '@/components/Press';
import { Pick, PickIcon } from '@/components/Picks';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { WorkPage } from '@/components/WorkPage';
import { WelcomeHero } from '@/components/WelcomeHero';
import { useAuth } from '@/auth/Auth';
import { METHODS } from '@/auth/config';
import { testContactBlocked } from '@/auth/testContacts';
import { PREVIEW_MONEY } from '@/data/mode';
import { emailCode, emailRequestGate } from '@/auth/emailCode';
import { authMessage, WalletOpenError } from '@/auth/types';
import { whilePrompting } from '@/security/prompting';
import { useSession } from '@/session';
import { font, MARGIN, usePalette } from '@/theme';

type Step =
  | 'start'
  | 'email'
  | 'code'
  | 'retryWallet'
  | 'creating'
  | 'look'
  | 'backup'
  | 'saving'
  | 'words'
  | 'saved'
  | 'import'
  | 'phrase'
  | 'connect'
  | 'finding'
  | 'existing';

type Backup = 'passkey' | 'email' | 'phrase';

/**
 * A rough shape check before Continue lights up: 12 or 24 words, or one key
 * (64 hex characters for EVM, with or without 0x, or a base58 Solana key).
 */
function secretLooksRight(text: string, kind: 'words' | 'key'): boolean {
  const t = text.trim();
  if (kind === 'words') {
    const n = t.split(/\s+/).filter(Boolean).length;
    return n === 12 || n === 24;
  }
  return /^(0x)?[0-9a-fA-F]{64}$/.test(t) || /^[1-9A-HJ-NP-Za-km-z]{86,90}$/.test(t);
}

/** Wallets people bring, with their own logos. */
const WALLETS: { name: string; logo: number | null }[] = [
  { name: 'MetaMask', logo: require('../../assets/wallets/metamask.svg') },
  { name: 'Coinbase Wallet', logo: require('../../assets/wallets/coinbase.svg') },
  { name: 'OKX Wallet', logo: require('../../assets/wallets/okx.png') },
  { name: 'Trust Wallet', logo: require('../../assets/wallets/trust.png') },
  { name: 'Another wallet', logo: null },
];

const WORDS = ['orbit', 'linen', 'quiet', 'harbor', 'velvet', 'ember', 'cobalt', 'meadow', 'signal', 'pocket', 'lantern', 'thistle'];

/**
 * First run. Make a wallet in one tap with Apple, Google or email (a Turnkey
 * wallet that only you can use, never held by Gloam), back it up, and land home.
 * People leaving an exchange or another wallet can bring theirs instead.
 */
export default function Welcome({ start = 'start' }: { /** Opens on one of its steps (dev-home). */ start?: Step }) {
  const p = usePalette();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const { finish, setAvatar, faceOf } = useSession();
  const [gender, setGender] = useState<'male' | 'female'>('male');
  const [lineup, setLineup] = useState<number[]>(() => shuffled(MALE));
  const [deal, setDeal] = useState(0);
  const [face, setFace] = useState<number | null>(null);
  const [step, setStep] = useState<Step>(start);
  const [via, setVia] = useState<'Apple' | 'Google' | 'email'>('Apple');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [backup, setBackup] = useState<Backup>('passkey');
  const [phrase, setPhrase] = useState('');
  /** What the import screen asks for: the words or a single private key. */
  const [secretKind, setSecretKind] = useState<'words' | 'key'>('words');
  const [emailRequests] = useState(emailRequestGate);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const auth = useAuth();
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  const social = async (which: 'Apple' | 'Google') => {
    if (auth.live && !(which === 'Apple' ? METHODS.apple : METHODS.google)) {
      setError(`${which} sign-in is coming soon. Use email for now.`);
      return;
    }
    setVia(which);
    setError(null);
    setStep('creating');
    try {
      await whilePrompting(() => (which === 'Apple' ? auth.apple() : auth.google()));
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setStep('look');
    } catch (e) {
      setStep('start');
      setError(authMessage(e));
    }
  };

  const sendCode = async () => {
    if (busy) return;
    if (!emailOk) {
      // The dimmed button still answers: say what it needs rather than doing nothing.
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      setError('Enter your email address.');
      return;
    }
    if (auth.live && testContactBlocked(email)) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      setError('Use your own email address.');
      return;
    }
    if (!emailRequests.begin()) return;
    const contact = email.trim();
    setBusy(true);
    setError(null);
    try {
      await auth.startEmail(contact);
      setEmail(contact);
      setCode('');
      setStep('code');
    } catch (e) {
      setError(authMessage(e));
    } finally {
      emailRequests.end();
      setBusy(false);
    }
  };

  const codeLength = auth.otp.length;
  const checkCode = async (c: string) => {
    if (c.length !== codeLength || busy || !emailRequests.begin()) return;
    setError(null);
    setStep('creating');
    try {
      await auth.finishEmail(c);
      setCode('');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setStep('look');
    } catch (e) {
      setCode('');
      setStep(e instanceof WalletOpenError ? 'retryWallet' : 'code');
      setError(authMessage(e));
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
    } finally {
      emailRequests.end();
    }
  };

  const done = (fresh: boolean, backedUp: boolean) => {
    finish({ fresh, backedUp });
    router.replace('/');
  };

  // Timed steps stand in for the real work (making keys, saving a backup, scanning chains).
  useEffect(() => {
    const next: Partial<Record<Step, [Step | 'home' | 'home-import', number]>> = {
      saving: ['saved', 1800],
      finding: ['home-import', 2400],
    };
    const n = next[step];
    if (!n) return;
    const t = setTimeout(() => {
      if (n[0] === 'home-import') {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        done(false, true);
      } else {
        setStep(n[0] as Step);
      }
    }, n[1]);
    return () => clearTimeout(t);
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  // With real sign-in, the account is the backup (email, Apple or Google brings it back); the sample phrase step is skipped.
  const afterFace = () => {
    if (auth.live) done(true, true);
    else setStep('backup');
  };
  const known = step === 'look' ? faceOf(auth.address) : null;
  useEffect(() => {
    if (known === null) return;
    const t = setTimeout(() => {
      setAvatar(known, auth.address);
      afterFace();
    }, 0);
    return () => clearTimeout(t);
  }, [known]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => {
    setError(null);
    setStep('start');
  };
  const openSecret = (kind: 'words' | 'key') => {
    if (kind !== secretKind) setPhrase('');
    setSecretKind(kind);
    setStep('phrase');
  };

  // One tray for every step: it stays up and changes inside, instead of dropping and rising again.
  const sheet = () => {
    switch (step) {
      case 'email':
        return (
        <Tray page title="" stepKey="email" locked={busy} onClose={close} footer={<Button label={busy ? 'Sending' : 'Send code'} large busy={busy} kind={emailOk ? 'primary' : 'secondary'} onPress={sendCode} />}>
          <Lead title={"What's your\nemail?"} />
          <View style={{ gap: 14 }}>
            <Field editable={!busy} value={email} onChange={(v) => { setEmail(v); setError(null); }} label="Email" placeholder="name@email.com" keyboard="email-address" onSubmit={sendCode} />
            <T size={14} tone={error ? 'danger' : 'soft'}>
              {error ?? 'We send a code to sign you in. Your email never touches the chain.'}
            </T>
          </View>
        </Tray>
        );
      case 'code':
        return (
        <Tray
          page
          title=""
          stepKey="code"
          locked={busy}
          onClose={close}
          onBack={() => { setCode(''); setError(null); setStep('email'); }}
          footer={
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Button label={busy ? 'Sending' : 'New code'} busy={busy} kind="secondary" large flex onPress={sendCode} />
              <Button label="Continue" kind={code.length === codeLength ? 'primary' : 'secondary'} large flex onPress={() => checkCode(code)} />
            </View>
          }>
          <Lead title={'Check your\nemail'} />
          <View style={{ gap: 18 }}>
            <T size={14} tone={error ? 'danger' : 'soft'} style={{ marginTop: -10 }}>
              {error ?? `We sent a code to ${email.trim()}`}
            </T>
            <CodeBoxes
              value={code}
              length={codeLength}
              letters={auth.otp.letters}
              onChange={(v) => {
                if (busy) return;
                setError(null);
                setCode(v);
                if (v.length === codeLength) checkCode(v);
              }}
            />
          </View>
        </Tray>
        );
      case 'retryWallet':
        return (
          <Tray
            page
            title=""
            stepKey="retryWallet"
            onClose={close}
            locked={busy}
            footer={
              <Button label="Try again" large busy={busy || !auth.retryWallet} onPress={async () => {
                if (!auth.retryWallet || !emailRequests.begin()) return;
                setBusy(true);
                try {
                  await auth.retryWallet();
                  setError(null);
                  setStep('look');
                } catch {
                  Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
                } finally {
                  emailRequests.end();
                  setBusy(false);
                }
              }} />
            }>
            <Lead title={'Your wallet\ndidn’t open'} sub="Your email is verified, so you don’t need another code." />
          </Tray>
        );
      case 'creating':
        return (
        <Working stepKey="creating" onClose={close} title="Opening your wallet" sub={via === 'email' ? 'Only you can use it, not even Gloam' : `Finish with ${via}, then it opens. Only you can use it.`} />
        );
      case 'look':
        // Signing back in: the face this account already picked, no picker.
        if (known !== null) return <Working stepKey="creating" onClose={close} title="Opening your wallet" sub="Only you can use it, not even Gloam" />;
        return (
        <Tray
          page
          title=""
          stepKey="look"
          onClose={() => {
            setAvatar(face ?? lineup[0], auth.address);
            afterFace();
          }}
          footer={
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Button
                label="Shuffle"
                kind="secondary"
                large
                flex
                onPress={() => {
                  const next = shuffled(gender === 'male' ? MALE : FEMALE);
                  setLineup(next);
                  setFace(next[0]);
                  setDeal((d) => d + 1);
                }}
              />
              <Button
                label="Use this"
                large
                flex
                onPress={() => {
                  setAvatar(face ?? lineup[0], auth.address);
                  afterFace();
                }}
              />
            </View>
          }>
          <Lead title="Pick your face" sub="Blindfolded, like your money." />
          <View>
            <View style={{ alignSelf: 'stretch' }}>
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
            </View>
            <Animated.View key={`${gender}-${deal}`} entering={FadeIn.duration(320)} style={{ alignSelf: 'stretch', marginTop: 44, marginHorizontal: -MARGIN }}>
              <AvatarCarousel faces={lineup} onChange={setFace} />
            </Animated.View>
          </View>
        </Tray>
        );
      case 'backup':
        return (
        <Tray
          page
          title=""
          stepKey="backup"
          onClose={() => done(true, false)}
          footer={
            <View style={{ gap: 6 }}>
              <Button label="Back up now" large onPress={() => setStep(backup === 'phrase' ? 'words' : 'saving')} />
              <Button label="Later" kind="quiet" onPress={() => done(true, false)} />
            </View>
          }>
          <Lead title={'Lose the phone,\nkeep the money'} />
          <View>
            <Pick first picture={<PickIcon name="key" size={44} on={p.surface} />} title="Passkey" sub={`Saved to ${PASSKEY_HOME} on this phone`} spoken="Passkey, recommended" chosen={backup === 'passkey'} onPress={() => setBackup('passkey')} />
            <Pick picture={<PickIcon name="mail" size={44} on={p.surface} />} title="Email backup" sub="Encrypted, only you can open it" spoken="Email backup" chosen={backup === 'email'} onPress={() => setBackup('email')} />
            <Pick picture={<PickIcon name="words" size={44} on={p.surface} />} title="Recovery phrase" sub="12 words you write down" spoken="Recovery phrase" chosen={backup === 'phrase'} onPress={() => setBackup('phrase')} />
          </View>
        </Tray>
        );
      case 'words':
        return (
        <Tray page title="" stepKey="words" onClose={close} onBack={() => setStep('backup')} footer={<Button label="I wrote them down" large onPress={() => setStep('saved')} />}>
          <Lead title={'Write these down,\nin order'} sub="Anyone with them can take your money." />
          <View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 8, columnGap: 8 }}>
              {WORDS.map((w, i) => (
                <Animated.View key={w} entering={FadeIn.delay(i * 40)} style={{ width: '31.5%', flexDirection: 'row', gap: 6, alignItems: 'center', paddingVertical: 11, paddingHorizontal: 10, borderRadius: 14, backgroundColor: p.surface }}>
                  <T size={12} tone="faint">
                    {i + 1}
                  </T>
                  <T size={16} weight="medium">
                    {w}
                  </T>
                </Animated.View>
              ))}
            </View>
          </View>
        </Tray>
        );
      case 'saving':
        return (
        <Working stepKey="saving" onClose={close} title={backup === 'passkey' ? 'Saving your passkey' : 'Sealing your backup'} sub={backup === 'passkey' ? `To your ${PASSKEY_HOME}` : 'Encrypted before it leaves this phone'} />
        );
      case 'saved':
        return (
        <EndPage
          front={<EndIcon name="key" />}
          title="You're backed up"
          sub={backup === 'passkey' ? 'Your passkey brings it all back' : backup === 'email' ? 'Your email and this passkey bring it back' : 'Your 12 words bring it all back'}
          onClose={() => done(true, true)}
          footer={<Button label="Go to my wallet" large onPress={() => done(true, true)} />}
        />
        );
      case 'import':
        return (
        <Tray page title="" stepKey="import" onClose={close}>
          <Lead title={'Bring your\nwallet'} />
          <View>
            <Pick first picture={<PickIcon name="words" size={44} on={p.surface} />} title="Recovery phrase" sub="12 or 24 words" spoken="Recovery phrase" onPress={() => openSecret('words')} />
            <Pick picture={<PickIcon name="key" size={44} on={p.surface} />} title="Private key" sub="From any EVM or Solana wallet" spoken="Private key" onPress={() => openSecret('key')} />
            <Pick picture={<PickIcon name="wallet" size={44} on={p.surface} />} title="Connect a wallet" sub="MetaMask, OKX and more" spoken="Connect a wallet" onPress={() => setStep('connect')} />
          </View>
        </Tray>
        );
      case 'phrase': {
        const isKey = secretKind === 'key';
        const ready = secretLooksRight(phrase, secretKind);
        return (
        <Tray page title={isKey ? 'Private key' : 'Recovery phrase'} stepKey={`phrase-${secretKind}`} onClose={close} onBack={() => setStep('import')} footer={<Button label="Continue" large kind={ready ? 'primary' : 'secondary'} onPress={() => ready && setStep('finding')} />}>
          <View style={{ paddingTop: 18, gap: 14 }}>
            <FreeInput
              text={phrase}
              onChangeText={setPhrase}
              placeholder={isKey ? 'Paste your private key' : 'Type or paste your words'}
              accessibilityLabel={isKey ? 'Private key' : 'Recovery phrase'}
              placeholderTextColor={p.textFaint}
              multiline
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              autoComplete="off"
              importantForAutofill="no"
              secureTextEntry={false}
              style={{ minHeight: 120, borderRadius: 16, backgroundColor: p.surface, padding: 16, fontFamily: font.regular, fontSize: 16, color: p.text, textAlignVertical: 'top' }}
            />
            <T size={14} tone="soft">
              {isKey ? 'Your key stays on this phone. Gloam never sees it.' : 'Your words stay on this phone. Gloam never sees them.'}
            </T>
            <PasteButton look="button" onText={setPhrase} />
          </View>
        </Tray>
        );
      }
      case 'connect':
        return (
        <Tray page title="Connect a wallet" stepKey="connect" onClose={close} onBack={() => setStep('import')}>
          <View style={{ paddingTop: 12, gap: 10 }}>
            {WALLETS.map((w) => (
              <Press
                key={w.name}
                haptic="select"
                onPress={() => setStep('finding')}
                accessibilityLabel={w.name}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, paddingHorizontal: 14, borderRadius: 16, backgroundColor: p.surface }}>
                {w.logo ? (
                  <Image source={w.logo} style={{ width: 32, height: 32, borderRadius: 9 }} contentFit="contain" />
                ) : (
                  <View style={{ width: 32, height: 32, borderRadius: 9, backgroundColor: p.surfaceRaised, alignItems: 'center', justifyContent: 'center' }}>
                    <Icon name="wallet" size={17} color={p.text} />
                  </View>
                )}
                <T size={16} weight="medium" style={{ flex: 1 }}>
                  {w.name}
                </T>
                <Icon name="chevron" size={16} color={p.textFaint} />
              </Press>
            ))}
          </View>
        </Tray>
        );
      case 'existing':
        return (
        <Tray title="Already on Gloam?" stepKey="existing" onClose={close}>
          <View style={{ paddingTop: 10, gap: 14 }}>
            <T size={15}>Signed in with Google or email on gloam.trade? Use the same one here.</T>
            <T size={15}>Used a browser wallet there? Sign in here with email, then tap Add this phone. Your balance, address and history come over.</T>
            <Button label="Got it" onPress={close} />
          </View>
        </Tray>
        );
      case 'finding':
        return (
        <Working stepKey="finding" onClose={close} title="Finding your money" sub={`Looking across all ${PRIVATE_NETWORKS.length} networks`} />
        );
      default:
        return null;
    }
  };


  return (
    <View style={{ flex: 1, backgroundColor: p.bg }}>
      <ScrollView
        contentContainerStyle={{ flexGrow: 1, paddingTop: insets.top + 12, paddingBottom: Math.max(insets.bottom, 16), paddingHorizontal: MARGIN }}
        contentInsetAdjustmentBehavior="never"
        showsVerticalScrollIndicator={false}
        alwaysBounceVertical={false}>
        <Mark size={30} ink={p.ink} paper={p.bg} />

        <View style={{ flexGrow: 1, justifyContent: 'center', paddingVertical: 20 }}>
          <WelcomeHero />
        </View>

        <Animated.View entering={FadeInDown.delay(100).duration(500)}>
          <T size={height < 740 ? 28 : 32} weight="medium" tight accessibilityRole="header" style={{ lineHeight: height < 740 ? 33 : 37 }}>
            {'Private money\non public chains.'}
          </T>
          <T size={15} tone="soft" style={{ marginTop: 8, marginBottom: 24 }}>
            Only you hold the keys.
          </T>
        </Animated.View>

        <Animated.View entering={FadeInDown.delay(180).duration(500)} style={{ gap: 10 }}>
          {/* One column, every way in the same size, so Apple's sign-in is as prominent as the
              others. Each phone's own sign-in leads: Apple on iPhone, Google on Android. */}
          <SignInButtons onSocial={social} onEmail={() => {
            setVia('email');
            setError(null);
            setStep('email');
          }} />
          {error && step === 'start' ? (
            <Animated.View entering={FadeIn.duration(200)}>
              <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
                {error}
              </T>
            </Animated.View>
          ) : null}
          {/* Not a fourth button: with real sign-in it says how to bring a gloam.trade wallet
              (the same sign-in, or Add this phone); bringing a phrase or key is the sample flow only. */}
          <Press
            haptic="select"
            accessibilityLabel={auth.live ? 'Already on Gloam? Bring your wallet' : 'I have a wallet'}
            onPress={() => {
              setError(null);
              setStep(auth.live || PREVIEW_MONEY ? 'existing' : 'import');
            }}
            style={{ alignSelf: 'center', paddingVertical: 12, paddingHorizontal: 16 }}>
            <T size={15} tone="soft">
              {auth.live ? 'Already on Gloam? ' : ''}
              <T size={15} weight="medium">
                {auth.live ? 'Bring your wallet' : 'I have a wallet'}
              </T>
            </T>
          </Press>
        </Animated.View>

      </ScrollView>
      {sheet()}
    </View>
  );
}

/** Apple, Google and email, stacked full width. The phone's own sign-in leads unless `quiet`. */
function SignInButtons({ onSocial, onEmail, quiet }: { onSocial: (which: 'Apple' | 'Google') => void; onEmail: () => void; quiet?: boolean }) {
  const p = usePalette();
  const { live } = useAuth();
  // A real build shows only the ways in that work on this phone: Apple on Android waits for its Services ID.
  const order = (Platform.OS === 'android' ? (['Google', 'Apple'] as const) : (['Apple', 'Google'] as const)).filter(
    (which) => !live || (which === 'Apple' ? METHODS.apple : METHODS.google),
  );
  return (
    <>
      {order.map((which, i) => {
        const lead = i === 0 && !quiet;
        return (
          <Button
            key={which}
            label={`Continue with ${which}`}
            kind={lead ? 'primary' : 'secondary'}
            large
            leading={which === 'Apple' ? <AppleLogo size={18} color={lead ? p.onInk : p.text} /> : <GoogleLogo size={17} />}
            onPress={() => onSocial(which)}
          />
        );
      })}
      <Button label="Continue with email" kind={order.length ? 'secondary' : 'primary'} large icon="mail" onPress={onEmail} />
    </>
  );
}

function Working({ title, sub, stepKey, onClose }: { title: string; sub: string; stepKey: string; onClose: () => void }) {
  return <WorkPage stepKey={stepKey} onClose={onClose} label={title} note={sub} slowNote="Taking longer than usual. Keep Gloam open." />;
}

/** Focus once the tray has risen: autoFocus alone can fire before the field is on screen. */
function useFocusSoon() {
  const ref = useRef<ComponentRef<typeof TextInput>>(null);
  useEffect(() => {
    const t = setTimeout(() => ref.current?.focus(), 380);
    return () => clearTimeout(t);
  }, []);
  return ref;
}

function Field({ editable = true, value, onChange, label, placeholder, keyboard, onSubmit }: { editable?: boolean; value: string; onChange: (v: string) => void; label: string; placeholder: string; keyboard?: 'email-address' | 'default'; onSubmit?: () => void }) {
  const p = usePalette();
  const ref = useFocusSoon();
  return (
    <TextInput
      maxFontSizeMultiplier={1.5}
      ref={ref}
      value={value}
      onChangeText={onChange}
      editable={editable}
      placeholder={placeholder}
      placeholderTextColor={p.textFaint}
      autoCapitalize="none"
      autoCorrect={false}
      keyboardType={keyboard}
      autoFocus
      returnKeyType="send"
      onSubmitEditing={onSubmit}
      textContentType={keyboard === 'email-address' ? 'emailAddress' : undefined}
      autoComplete={keyboard === 'email-address' ? 'email' : undefined}
      accessibilityLabel={label}
      style={{ height: 52, borderRadius: 16, backgroundColor: p.surface, paddingHorizontal: 16, fontFamily: font.regular, fontSize: 16, color: p.text }}
    />
  );
}

/** Six boxes over one hidden field, so the system can fill the code from a text. */
function CodeBoxes({ value, onChange, length = 6, letters = false }: { value: string; onChange: (v: string) => void; length?: number; letters?: boolean }) {
  const p = usePalette();
  const ref = useFocusSoon();
  return (
    <View>
      <View style={{ flexDirection: 'row', gap: 8 }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        {Array.from({ length }).map((_, i) => (
          <View key={i} style={{ flex: 1, height: 54, borderRadius: 15, backgroundColor: p.surface, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: i === value.length ? p.ink : p.surface }}>
            <T size={20} weight="medium">
              {value[i] ?? ''}
            </T>
          </View>
        ))}
      </View>
      <TextInput
        maxFontSizeMultiplier={1.5}
        ref={ref}
        value={value}
        onChangeText={(v) => onChange(emailCode(value, v, length, letters))}
        keyboardType={letters ? 'default' : 'number-pad'}
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="oneTimeCode"
        autoComplete="one-time-code"
        accessibilityLabel={`Code, ${length} ${letters ? 'characters' : 'digits'}`}
        autoFocus
        style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, opacity: 0.02, color: 'transparent' }}
      />
    </View>
  );
}
