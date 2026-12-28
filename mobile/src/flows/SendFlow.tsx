import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { TextInput, View } from 'react-native';

import { AmountPage } from '@/components/AmountPage';
import { Button } from '@/components/Button';
import { Icon } from '@/components/Icon';
import { EndIcon, EndPage, FlatPage } from '@/components/EndPage';
import { Fact } from '@/components/Facts';
import { LinkReady } from '@/components/LinkReady';
import { OthersSee } from '@/components/OthersSee';
import { CoinOn, Pick, PickIcon, Picks } from '@/components/Picks';
import { Press } from '@/components/Press';
import { CAN_SCAN, ScanView } from '@/components/Scan';
import { Waiting } from '@/components/Loaders';
import { ReviewPage } from '@/components/ReviewPage';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { LiveSendFlow } from '@/flows/LiveSendFlow';
import { avatars } from '@/data/avatars';
import { claimLinkFor, holdings, usd, type Move } from '@/data/mock';
import { MONEY_LIVE } from '@/data/mode';
import { cashOutFee, CASH_OUT_FEE_PERCENT } from '@/data/fees';
import { networkNamed } from '@/data/networks';
import { readScanned } from '@/money/scanned';
import { useActivity } from '@/activity';
import { personLabel, usePeople } from '@/people';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

type Step = 'amount' | 'to' | 'scan' | 'review' | 'sealing' | 'done';
type Mode = 'send' | 'cashout';

const COPY = {
  send: {
    title: 'Send',
    toTitle: 'To',
    placeholder: '@name or address',
    hold: 'Slide to send',
    sealing: 'Sealing your payment',
    sending: 'Sending',
    done: 'Sent',
  },
  cashout: {
    title: 'Cash out',
    toTitle: 'To your wallet',
    placeholder: 'Wallet address',
    hold: 'Slide to cash out',
    sealing: 'Sealing your cash out',
    sending: 'Sending',
    done: 'Sent',
  },
};

type SendProps = {
  mode: Mode;
  onClose: () => void;
  /** Called once, when the payment lands. */
  onDone: (m: Move) => void;
  onReceipt: (m: Move) => void;
  /** A payment request link to pay (real money only). */
  start?: string;
  /** Who it goes to, already known (a scanned Gloam address or @name): filled in, to be checked like a typed one. */
  to?: string;
  /** Opens Add money, offered when there is nothing to send yet; on the network a request asks to be paid on. */
  onAdd?: (network?: string) => void;
  /** Opens the move to the new vault, offered when the only money to send is in an old vault (real money only). */
  onMove?: () => void;
};

/**
 * With real money on, sending and cashing out run on the real balance
 * (LiveSendFlow: proved on the phone, dry-run against the vault, sent only with
 * MONEY_SEND_LIVE on). The sample flow never runs against a real balance.
 */
export function SendFlow(props: SendProps) {
  if (MONEY_LIVE) return <LiveSendFlow mode={props.mode} onClose={props.onClose} start={props.start} to={props.to} onAdd={props.onAdd} onMove={props.onMove} />;
  return <SampleSendFlow {...props} />;
}

function SampleSendFlow({ mode, onClose, onDone, onReceipt, onAdd, to: known }: SendProps) {
  const p = usePalette();
  const c = COPY[mode];
  const [step, setStep] = useState<Step>('amount');
  const [typed, setTyped] = useState('0');
  const [to, setTo] = useState(known ?? '');
  const [asLink, setAsLink] = useState(false);
  const [phase, setPhase] = useState<'proof' | 'send'>('proof');
  const { prefs, startNetwork, hidden } = useSession();
  // Starts on the coin that sits on the network Home is on (else your default), when there is one.
  const [coin, setCoin] = useState(() => Math.max(0, holdings.findIndex((h) => h.network === startNetwork)));
  const [made, setMade] = useState<Move | null>(null);
  const { coinBalance, moves, balance: total } = useActivity();
  const people = usePeople();
  const [savedNow, setSavedNow] = useState(false);
  // How many times Face ID said no; the slider resets each time.
  const [denied, setDenied] = useState(0);

  const value = Number(typed) || 0;
  const balance = coinBalance(holdings[coin].symbol);
  const over = value > balance;
  const raw = to.trim();
  const address = /^(0x|gloamr[123])/i.test(raw);
  const who = asLink ? 'a claim link' : mode === 'cashout' || address ? short(raw) : raw.startsWith('@') ? raw : `@${raw}`;
  const link = made ? claimLinkFor(made) : '';
  // The last few people you paid, newest first, not counting the ones already saved.
  const recent: string[] = [];
  for (const m of moves) {
    if (recent.length >= 5) break;
    if (m.kind !== 'out' || m.who === 'Claim link') continue;
    const r = m.to ?? (m.who.startsWith('@') ? m.who : null);
    if (r && !people.has(r) && !recent.some((x) => x.toLowerCase() === r.toLowerCase())) recent.push(r);
  }
  const pick = (r: string) => {
    setAsLink(false);
    setTo(r);
  };
  const canSave = mode === 'send' && !asLink && who.startsWith('@') && (savedNow || !people.has(who));

  useEffect(() => {
    if (step !== 'sealing') return;
    const t1 = setTimeout(() => setPhase('send'), 1300);
    // The payment lands once: record it, then the success screen stays until you leave it.
    const t2 = setTimeout(() => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      const m: Move = {
        id: String(Date.now()),
        kind: mode === 'cashout' ? 'cashout' : 'out',
        who: asLink ? 'Claim link' : mode === 'cashout' ? `To ${short(raw)}` : who,
        at: Date.now(),
        usd: value,
        coin: holdings[coin].symbol as 'USDC' | 'USDT' | 'USDG',
        to: mode === 'send' && !asLink ? (address ? raw : who) : undefined,
      };
      setMade(m);
      onDone(m);
      setStep('done');
    }, 2300);
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  // An empty wallet gets the way to fill it, not a keypad that can't go anywhere.
  if (step === 'amount' && total <= 0) return <NothingToSpend mode={mode} onClose={onClose} onAdd={onAdd} />;

  if (step === 'amount') {
    return (
      <AmountPage
        title={c.title}
        onClose={onClose}
        typed={typed}
        onType={setTyped}
        line={over ? 'More than your balance' : hidden ? 'Balance hidden' : `$${usd(balance).whole}.${usd(balance).cents} to ${mode === 'send' ? 'send' : 'cash out'}`}
        wrong={over}
        ready={value > 0 && !over}
        onNext={() => setStep('to')}>
        <Picks>
          <Pick
            first
            picture={<CoinOn logo={holdings[coin].logo} badge={networkNamed(holdings[coin].network).logo} />}
            title={holdings[coin].symbol}
            sub={`On ${holdings[coin].network}`}
            spoken={`Pay in ${holdings[coin].symbol}`}
            onPress={() => setCoin((n) => (n + 1) % holdings.length)}
          />
          <Pick picture={raw ? <Face to={raw} size={36} /> : <PickIcon name={asLink ? 'link' : mode === 'send' ? 'person' : 'wallet'} />} title={asLink ? 'A claim link' : raw ? personLabel(raw) : 'Who to'} sub={raw || asLink ? 'Tap to change' : c.placeholder} spoken={raw ? `To ${personLabel(raw)}` : 'Who to'} onPress={() => setStep('to')} />
        </Picks>
      </AmountPage>
    );
  }

  if (step === 'scan') {
    return (
      <Tray page title="Scan a code" stepKey="scan" onClose={onClose} onBack={() => setStep('to')}>
        <ScanView
          hint={mode === 'send' ? 'A Gloam address, an @name or a payment request.' : 'A wallet address.'}
          onCode={(text) => {
            const s = readScanned(text);
            if (s.kind === 'to') setTo(s.text);
            setStep('to');
          }}
        />
      </Tray>
    );
  }

  if (step === 'to') {
    const ready = asLink || to.trim().length > 1;
    return (
      <Tray
        page
        title={value > 0 ? `${c.title} $${usd(value).whole}.${usd(value).cents} to` : `${c.title} to`}
        stepKey="to"
        onClose={onClose}
        onBack={() => setStep('amount')}
        footer={<Button label="Next" large kind={ready ? 'primary' : 'secondary'} onPress={() => ready && setStep(value > 0 ? 'review' : 'amount')} />}>
        <View style={{ paddingTop: 14, gap: 16 }}>
          <View
            style={{
              height: 52,
              borderRadius: 18,
              backgroundColor: p.surface,
              flexDirection: 'row',
              alignItems: 'center',
              paddingHorizontal: 16,
              gap: 10,
            }}>
            <TextInput
              maxFontSizeMultiplier={1.5}
              value={to}
              onChangeText={(v) => {
                setAsLink(false);
                setTo(v);
              }}
              placeholder={c.placeholder}
              placeholderTextColor={p.textFaint}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              autoComplete="off"
              style={{ flex: 1, fontFamily: font.regular, fontSize: 16, color: p.text }}
            />
            {CAN_SCAN ? (
              <Press haptic="select" hitSlop={8} onPress={() => setStep('scan')} accessibilityLabel="Scan a code">
                <Icon name="scan" size={22} color={p.textSoft} />
              </Press>
            ) : null}
          </View>

          {mode === 'send' ? (
            <>
              <Pick
                first
                picture={<PickIcon name="link" size={40} on={p.sealSoft} />}
                title="Send as a link"
                sub="They don’t need Gloam yet"
                spoken="Send as a link, They don’t need Gloam yet"
                chosen={asLink}
                onPress={() => {
                  setTo('');
                  setAsLink(true);
                }}
              />
              <View style={{ marginTop: -8 }}>
                {[...people.saved, ...recent].map((r) => (
                  <Pick key={r} first picture={<Face to={r} size={40} />} title={personLabel(r)} spoken={`Pay ${personLabel(r)}`} chosen={raw.toLowerCase() === r.toLowerCase()} onPress={() => pick(r)} />
                ))}
              </View>
            </>
          ) : (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, height: 52, borderRadius: 16, paddingHorizontal: 14, backgroundColor: p.surface }}>
              <Image source={networkNamed(holdings[coin].network).logo} style={{ width: 24, height: 24, borderRadius: 7 }} />
              <T size={14} tone="soft" style={{ flex: 1 }}>
                Lands on {holdings[coin].network} as
              </T>
              <Image source={holdings[coin].logo} style={{ width: 20, height: 20, borderRadius: 10 }} />
              <T size={16} weight="medium">
                {holdings[coin].symbol}
              </T>
            </View>
          )}
        </View>
      </Tray>
    );
  }

  if (step === 'review') {
    return (
      <ReviewPage
        onClose={onClose}
        onBack={() => setStep('to')}
        picture={asLink || mode === 'cashout' ? <PickIcon name={asLink ? 'link' : 'up'} size={52} on={p.surface} /> : <Face to={raw} size={52} />}
        amount={`$${usd(value).whole}.${usd(value).cents}`}
        sub={`${holdings[coin].symbol} on ${holdings[coin].network}, ${asLink ? 'as' : 'to'} ${who}`}
        denied={denied}
        action={
          <SlideToConfirm
            key={denied}
            label={c.hold}
            onDone={async () => {
              if (prefs.faceId && !(await confirmWithBiometrics(mode === 'cashout' ? 'Confirm this cash out' : 'Confirm this payment'))) {
                setDenied((d) => d + 1);
                return;
              }
              setStep('sealing');
            }}
          />
        }>
        <OthersSee
          front={mode === 'cashout' ? `$${usd(value).whole}.${usd(value).cents} to ${short(raw)}` : undefined}
          says={mode === 'cashout' ? 'The amount and address are public. Which deposit it came from is not.' : 'That a payment was made. Not who paid, who was paid, or how much.'}
        />
        <View>
          <Fact first label="Fee" value={mode === 'cashout' ? `$${usd(cashOutFee(value)).whole}.${usd(cashOutFee(value)).cents} (${CASH_OUT_FEE_PERCENT})` : 'Free'} />
          {mode === 'cashout' ? <Fact label="They get" value={`$${usd(value - cashOutFee(value)).whole}.${usd(value - cashOutFee(value)).cents}`} /> : null}
        </View>
      </ReviewPage>
    );
  }

  if (step === 'done') {
    const held = holdings[coin];
    const typed = `${usd(value).whole}.${usd(value).cents}`;
    if (asLink && made) return <LinkReady amount={`$${typed}`} coins={`${typed} ${held.symbol}`} symbol={held.symbol} network={held.network} link={link} hidden={Boolean(hidden)} onClose={onClose} />;
    return (
      <EndPage
        front={mode === 'cashout' ? <EndIcon name="up" /> : <Face to={who} size={92} />}
        big
        title={hidden ? '••••' : `$${usd(value).whole}.${usd(value).cents}`}
        sub={mode === 'cashout' ? `Sent to ${short(raw)}, after the fee` : `Sent to ${who}, privately`}
        onClose={onClose}
        footer={
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button label="Receipt" kind="secondary" large flex onPress={() => made && onReceipt(made)} />
            <Button label="Done" large flex onPress={onClose} />
          </View>
        }>
        {canSave ? (
          <Press
            haptic="select"
            disabled={savedNow}
            onPress={() => {
              people.add(who);
              setSavedNow(true);
            }}
            accessibilityLabel={savedNow ? `${who} saved` : `Save ${who}`}
            style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 14, height: 40, paddingHorizontal: 16, borderRadius: 20, backgroundColor: p.surface }}>
            <Icon name={savedNow ? 'check' : 'plus'} size={16} color={p.text} />
            <T size={14} weight="medium">
              {savedNow ? 'Saved' : `Save ${who}`}
            </T>
          </Press>
        ) : null}
      </EndPage>
    );
  }

  return (
    <Tray page title={c.title} stepKey={step} onClose={onClose} locked>
      <Waiting label={phase === 'proof' ? c.sealing : c.sending} note={phase === 'proof' ? 'On your phone, nowhere else' : 'Almost there'} />
    </Tray>
  );
}

/** An @name's face, or a wallet mark for a plain address. */
export function Face({ to, selected, size = 48 }: { to: string; selected?: boolean; size?: number }) {
  const p = usePalette();
  if (to.startsWith('@')) return <Avatar name={to.slice(1)} selected={selected} size={size} />;
  return (
    <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: p.surface, borderWidth: selected ? 2 : 0, borderColor: p.ink, alignItems: 'center', justifyContent: 'center' }}>
      <Icon name="wallet" size={size * 0.42} color={p.text} />
    </View>
  );
}

function short(a: string) {
  const v = a.trim();
  return v.length > 14 ? `${v.slice(0, 6)}…${v.slice(-4)}` : v;
}

export function Avatar({ name, selected, size = 52, source }: { name: string; selected?: boolean; size?: number; source?: number }) {
  const p = usePalette();
  // The sample faces belong to the sample people only: a real @name never wears one.
  const pic = source ?? (!MONEY_LIVE && Object.hasOwn(avatars, name) ? avatars[name] : undefined);
  if (pic) {
    return (
      <View style={{ width: size, height: size, borderRadius: size / 2, padding: selected ? 2.5 : 0, borderWidth: selected ? 2 : 0, borderColor: p.ink }}>
        <Image source={pic} style={{ flex: 1, borderRadius: size, backgroundColor: p.surface, borderWidth: 1, borderColor: p.line }} accessibilityLabel={`@${name}`} />
      </View>
    );
  }
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: '#2A2C30',
        borderWidth: selected ? 2 : 0,
        borderColor: p.ink,
        alignItems: 'center',
        justifyContent: 'center',
      }}>
      <T size={size * 0.4} weight="medium" style={{ color: '#F4F5F6' }}>
        {name.slice(0, 1).toUpperCase()}
      </T>
    </View>
  );
}

/**
 * Nothing in the private balance to send or cash out. Says so and offers Add
 * money (when the caller can open it) instead of an amount that can't go on.
 * When money is already on its way in, it says that instead.
 */
export function NothingToSpend({ mode, onClose, onAdd }: { mode: Mode; onClose: () => void; onAdd?: () => void }) {
  const { moves } = useActivity();
  const verb = mode === 'send' ? 'send' : 'cash out';
  const coming = moves.some((m) => m.state === 'arriving' && (m.kind === 'add' || m.kind === 'in'));
  return (
    <FlatPage
      stepKey="empty"
      title={coming ? 'Your money is on its way' : `Nothing private to ${verb} yet`}
      sub={coming ? `You can ${verb} it once it lands.` : onAdd ? `Add money first, then you can ${verb} it.` : 'Add money first, then come back here.'}
      onClose={onClose}
      footer={
        onAdd && !coming ? (
          <View style={{ gap: 6 }}>
            <Button label="Add money" large onPress={() => onAdd()} />
            <Button label="Not now" kind="quiet" onPress={onClose} />
          </View>
        ) : undefined
      }
    />
  );
}
