import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { Share, View } from 'react-native';

import { Amount } from '@/components/Amount';
import { Button } from '@/components/Button';
import { EndIcon, EndPage, FlatPage } from '@/components/EndPage';
import { Explorer } from '@/components/Explorer';
import { Fact } from '@/components/Facts';
import { Icon } from '@/components/Icon';
import { Ribs } from '@/components/Wave';
import { WorkPage } from '@/components/WorkPage';
import { KIND, moveCoin } from '@/components/MoveRow';
import { MONEY_LIVE, MONEY_SEND_LIVE } from '@/data/mode';
import { BRING_ROW } from '@/money/chains/bringIn';
import { FAR_ROW } from '@/money/farBuy';
import { NOT_IN, NO_ROOM } from '@/money/history';
import { useMoney } from '@/money/MoneyProvider';
import { BringOnItsWay } from '@/flows/BringToStarknet';
import { FarBuyPage } from '@/flows/FarBuyPage';
import { ProvePaymentPage } from '@/flows/ProvePaymentPage';
import { AcceptPayment } from '@/flows/AcceptPayment';
import { ChainLinkPanel, linkChain } from '@/flows/ChainLinkPanel';
import { CrossingCard } from '@/flows/CrossingCard';
import { SentLinkPanel } from '@/flows/SentLinkPanel';
import { ChainTakeBack, VaultTakeBack, type TakeLook } from '@/flows/TakeBackPage';
import { TakeOutPage } from '@/flows/TakeOutPage';
import { OthersSee } from '@/components/OthersSee';
import { CoinOn, PickIcon } from '@/components/Picks';
import type { SentLink } from '@/money/spend';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { coinLogo, proofLinkFor, type Move } from '@/data/mock';
import { COIN_NETWORK, NETWORKS } from '@/data/networks';
import { fullDate, receiptNo } from '@/data/time';
import { cashOutFee, CASH_OUT_FEE_PERCENT } from '@/data/fees';
import { usd } from '@/data/mock';
import { Avatar } from '@/flows/SendFlow';
import { usePalette } from '@/theme';

type Step = 'receipt' | 'prove' | 'proving' | 'proved' | 'provepage' | 'takeback' | 'accepted' | 'gone' | 'in' | 'takeout' | 'home';

/** Only a payment between two people (or a link) can be proved; adds and cash outs are on the chain already. */
export function canProve(m: Move) {
  // A payment listed from the boards (rx-) or the vault's events (wa-) has no note on this phone to prove it with.
  if (m.id.startsWith('rx-') || m.id.startsWith('wa-')) return false;
  // A move of an account on its own chain: the vaults' proof of payment doesn't cover those networks.
  if (m.account) return false;
  return (m.kind === 'in' || m.kind === 'out') && m.state !== 'arriving' && !m.claimed && !m.parts;
}

/** Who paid is never known for a payment the backup holds (the payer is private too). */
const UNKNOWN_PAYER = 'Private payment';

const short = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);

/** A payment this phone is sending, not seen in the vault yet. */
const leaving = (m: Move) => m.state === 'arriving' && m.kind === 'out' && !m.parts;

function headline(m: Move) {
  if (m.parts && !m.parts.complete) return 'Partial private payment';
  if (m.account?.accept) return 'A private payment for you';
  if (m.account?.back) return m.who;
  if (leaving(m)) return m.who === UNKNOWN_PAYER ? 'Sending privately' : `Sending to ${m.who}`;
  if (m.state === 'arriving' && m.who === UNKNOWN_PAYER) return 'A private payment on its way';
  if (m.state === 'arriving' && m.kind === 'swap') return m.who === 'Name claim refund' ? 'From a name claim that didn’t go through' : 'From a swap that didn’t go through';
  if (m.claimed) return `Claimed @${m.claimed}`;
  if (m.eta === NOT_IN) return m.who;
  if (m.state === 'arriving') return `Arriving ${m.who.replace(/^From /, 'from ')}`;
  if (m.who === 'Claim link') return 'Sent as a claim link';
  if (m.who === 'Claimed a link' || m.who === 'Took back a link') return m.who;
  if (m.kind === 'in' && m.who === UNKNOWN_PAYER) return 'Received privately';
  if (m.kind === 'in') return `Received from ${m.who}`;
  if (m.kind === 'out' && m.who === UNKNOWN_PAYER) return 'Sent privately';
  if (m.kind === 'out') return `Sent to ${m.who}`;
  if (m.kind === 'add') return `Added ${m.who.replace(/^From /, 'from ')}`;
  if (m.kind === 'swap') return /^(Swap refunded|Bought |Sold )/.test(m.who) ? m.who : `Swapped ${m.who}`;
  return `Cashed out ${m.who.replace(/^To /, 'to ')}`;
}

function whoSees(m: Move) {
  if (m.eta === NOT_IN) return "The vault hasn't seen it, so it isn't private yet. It counts once it lands.";
  if (m.account) return m.account.sees;
  if (leaving(m)) return 'It counts as sent once the network shows it. If it never went out, the money is still in your balance.';
  if (m.state === 'arriving' && m.who === UNKNOWN_PAYER) return 'It counts once it is secured. Only you and whoever paid you can see it.';
  if (m.state === 'arriving' && m.kind === 'swap') return 'Someone else can see an amount waiting, not that it is yours. It counts once it is back.';
  if (m.claimed) return 'Nobody can see which wallet paid for it. The name and who holds it are public, like any name.';
  if (m.who === 'Claim link') return 'Only you and whoever opened the link can see it.';
  if (m.kind === 'in' && m.who === UNKNOWN_PAYER) return 'Only you and whoever paid you can see this payment.';
  if (m.kind === 'in' || m.kind === 'out') return `Only you and ${m.who} can see this payment.`;
  if (m.kind === 'add') return 'The deposit into Gloam is public. Where it went after is not.';
  if (m.across) return `Your ${m.gave?.network ?? ''} account, your Gloam wallet and both amounts are public, so the two can be linked. What you do with the money after is not.`;
  // SDK SWAP_PUBLIC
  if (m.kind === 'swap') return 'Nobody can see it was you. The coins and amounts are public, like any trade on the exchange it goes through.';
  return 'The amount and the address are public. Which deposit it came from is not.';
}

/**
 * A receipt for one payment, and a way to prove it to someone else: a link
 * that shows that payment and nothing more.
 */
export function ReceiptTray(props: { move: Move; sealed: boolean; onClose: () => void }) {
  // Money moving into Starknet has a page of its own: how far it is, and how it ended.
  if (props.move.id.startsWith(BRING_ROW)) return <BringOnItsWay id={props.move.id.slice(BRING_ROW.length)} onClose={props.onClose} />;
  if (props.move.id.startsWith(FAR_ROW)) return <FarBuyPage id={props.move.id.slice(FAR_ROW.length)} onClose={props.onClose} />;
  return <Receipt {...props} />;
}

function Receipt({ move, sealed, onClose }: { move: Move; sealed: boolean; onClose: () => void }) {
  const p = usePalette();
  const [step, setStep] = useState<Step>('receipt');
  const [copied, setCopied] = useState<'ref' | 'link' | null>(null);
  const [linkTaken, setLinkTaken] = useState(false);
  const [taking, setTaking] = useState<SentLink | null>(null);
  const [looking, setLooking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  /** The vault was asked just now, and has no room for this refund. */
  const [noRoom, setNoRoom] = useState(false);
  const money = useMoney();
  const k = KIND[move.kind];
  const net = NETWORKS.find((n) => n.name === (move.network ?? COIN_NETWORK[move.coin]));
  const logo = moveCoin(move);
  const ref = receiptNo(move.id);
  const link = proofLinkFor(move);
  const person = move.who.startsWith('@') && !move.claimed;

  useEffect(() => {
    if (step !== 'proving') return;
    const t = setTimeout(() => {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setStep('proved');
    }, 2600);
    return () => clearTimeout(t);
  }, [step]);

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(null), 1600);
    return () => clearTimeout(t);
  }, [copied]);

  const copy = async (what: 'ref' | 'link') => {
    await Clipboard.setStringAsync(what === 'ref' ? ref : link);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setCopied(what);
  };

  if (step === 'prove') {
    return (
      <Tray page title="Prove this payment" stepKey="prove" onClose={onClose} onBack={() => setStep('receipt')} footer={<Button label="Make the proof" large onPress={() => setStep('proving')} />}>
        <T size={28} weight="medium" tight style={{ marginTop: 18 }}>
          {'Show this payment,\nand nothing else'}
        </T>
        <T size={14} tone="soft" style={{ marginTop: 6 }}>
          A link anyone can check, no account needed. Once you share it, it can’t be taken back.
        </T>
        <View style={{ marginTop: 18 }}>
          {/* What gloam.trade/verify shows for a proof of payment: that it was made, not who made it or got it. */}
          <Fact first label="They see" value="The amount, date and network" />
          <Fact label="They never see" value="Who paid, or who got it" />
          <Fact label="Nor" value="Your balance, or other payments" />
        </View>
      </Tray>
    );
  }

  if (step === 'proving') {
    return <WorkPage stepKey="proving" onClose={onClose} label="Making the proof" note="On this phone, a few seconds" />;
  }

  if (step === 'proved') {
    return (
      <EndPage
        stepKey="proved"
        front={<EndIcon name="check" />}
        title="Proof ready"
        sub="It shows this payment and nothing else."
        onClose={onClose}
        footer={
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Button label={copied === 'link' ? 'Copied' : 'Copy'} kind="secondary" large flex onPress={() => copy('link')} />
            <Button label="Share" large flex onPress={() => Share.share({ message: link }).catch(() => {})} />
          </View>
        }
      />
    );
  }

  const amountShown = sealed || move.hiddenAmount ? '••••' : `$${usd(move.usd).whole}.${usd(move.usd).cents}`;
  const coinPicture = (size: number, on: string) => (logo ? <CoinOn logo={coinLogo[logo]} badge={net?.logo} size={size} on={on} /> : <PickIcon name="link" size={size} on={p.surface} />);
  const back = () => setStep('receipt');
  if (step === 'provepage') return <ProvePaymentPage moveId={move.id} onClose={onClose} onBack={back} />;
  if (step === 'takeback') {
    const look: TakeLook = { amount: amountShown, picture: coinPicture(52, p.bg), front: coinPicture(92, p.bg) };
    if (taking) return <VaultTakeBack link={taking} look={look} onClose={onClose} onBack={back} />;
    const l = move.account?.link;
    if (l) return <ChainTakeBack chain={linkChain(l.url)} account={l.account} url={l.url} look={look} onClose={onClose} onBack={back} />;
  }
  if (step === 'takeout') return <TakeOutPage moveId={move.id} network={net?.name ?? ''} look={{ amount: amountShown, picture: coinPicture(52, p.bg), front: coinPicture(92, p.bg) }} onClose={onClose} onBack={back} />;
  if (step === 'home') return <EndPage front={coinPicture(92, p.bg)} landed big title={amountShown} sub="Back in your private balance" onClose={onClose} />;
  if (step === 'gone') {
    return (
      <FlatPage
        stepKey="gone"
        title="It never went in"
        sub={`Gloam just looked on ${net?.name ?? 'the network'}, and the vault doesn't have it. Nothing left your wallet for it, so it's off your list. If it lands after all, it comes back by itself.`}
        onClose={onClose}
      />
    );
  }
  if (step === 'in') return <EndPage front={coinPicture(92, p.bg)} landed big title={amountShown} sub="It's in. Your private balance has it in a moment." onClose={onClose} />;
  if (step === 'accepted') return <EndPage front={coinPicture(92, p.bg)} big title={amountShown} sub="Yours now, in your private balance" onClose={onClose} />;

  const arriving = move.state === 'arriving';
  /** A deposit the vault doesn't show after a while: looked for again now, and off the list if it isn't there. */
  const notIn = move.kind === 'add' && move.eta === NOT_IN && !move.account ? money.letGoOfAdd : null;
  const lookAgain = async () => {
    if (!notIn || looking) return;
    setLooking(true);
    setProblem(null);
    try {
      setStep(await notIn(move.id));
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setLooking(false);
    }
  };
  /** A swap or name claim that didn't go through, its money held: brought back from here, or a swap's taken out when the vault has no room. */
  const held = arriving && move.kind === 'swap' ? money.bringBack : null;
  const bring = async () => {
    if (!held || looking) return;
    setLooking(true);
    setProblem(null);
    try {
      if ((await held(move.id)) === 'back') setStep('home');
      else setNoRoom(true);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setLooking(false);
    }
  };
  const stuck = noRoom || move.eta === NO_ROOM;
  /** Received, and its payer could still spend it back: the app secures it while open once Auto-secure is on (Settings). */
  const unsecured = MONEY_SEND_LIVE && arriving && move.kind === 'in' && move.who === UNKNOWN_PAYER && !move.account?.accept;
  // The part of it anyone can read, in front of the glass. Nothing there when all of it is private.
  const cents = `$${usd(move.usd).whole}.${usd(move.usd).cents}`;
  const covered = sealed || move.hiddenAmount;
  const front =
    move.across
      ? 'Both coins and both amounts'
      : move.account || linkTaken
      ? undefined
      : move.claimed
        ? `@${move.claimed}`
        : move.kind === 'cashout'
          ? covered
            ? 'The address and the amount'
            : `${cents} ${move.who.replace(/^To /, 'to ')}`
          : move.kind === 'add'
            ? covered
              ? 'The wallet and the amount'
              : `${cents} ${move.who.replace(/^From /, 'from ')}`
            : move.kind === 'swap' && !arriving
              ? 'Both coins and both amounts'
              : undefined;
  const fee = move.account
    ? sealed && move.account.fee !== 'Free'
      ? 'Hidden'
      : move.account.fee
    : move.claimed
      ? `${CASH_OUT_FEE_PERCENT} vault fee`
      : move.kind === 'swap'
        ? move.across
          ? `${CASH_OUT_FEE_PERCENT}, plus the bridge’s`
          : `${CASH_OUT_FEE_PERCENT}, plus the pool's`
        : move.kind === 'cashout'
          ? sealed
            ? CASH_OUT_FEE_PERCENT
            : `$${usd(cashOutFee(move.usd)).whole}.${usd(cashOutFee(move.usd)).cents} (${CASH_OUT_FEE_PERCENT})`
          : 'Free';
  return (
    <Tray
      page
      title="Receipt"
      stepKey="receipt"
      onClose={onClose}
      footer={
        move.account?.accept ? (
          <AcceptPayment large account={move.account.accept.account} payments={[move.account.accept.payment]} onDone={() => setStep('accepted')} />
        ) : unsecured && !money.autoReceive ? (
          <Button label="Secure it now" large onPress={() => money.setAutoReceive(true)} />
        ) : notIn ? (
          <View style={{ gap: 10 }}>
            {problem ? (
              <T size={13} tone="danger" announce>
                {problem}
              </T>
            ) : null}
            <Button label="Look again, or cancel it" large busy={looking} onPress={() => void lookAgain()} />
          </View>
        ) : held ? (
          <View style={{ gap: 10 }}>
            {problem || noRoom ? (
              <T size={13} tone={problem ? 'danger' : 'soft'} announce>
                {problem ?? `The vault has no room for it right now. It stays held for you${money.takeOut && move.id.startsWith('swr-') ? ', or take it out to your wallet, where it’s public' : ''}.`}
              </T>
            ) : null}
            <Button label={stuck ? 'Try again' : 'Bring it back'} large busy={looking} onPress={() => void bring()} />
            {stuck && money.takeOut && move.id.startsWith('swr-') ? <Button label="Take it out to your wallet" kind="secondary" large onPress={() => setStep('takeout')} /> : null}
          </View>
        ) : undefined
      }>
      <View style={{ paddingTop: 18 }}>
        <View style={{ flexDirection: 'row' }}>
          {person ? <Avatar name={move.who.slice(1)} size={52} /> : <PickIcon name={move.who === 'Claim link' ? 'link' : k.icon} size={52} on={p.surface} />}
        </View>
        <View style={{ marginTop: 14, marginLeft: -2 }}>
          <Amount value={move.usd} size={46} sealed={sealed || move.hiddenAmount} />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 4 }}>
          {arriving ? <Ribs size={14} color={p.text} /> : null}
          <T size={14} tone="soft" style={{ flexShrink: 1 }}>
            {`${linkTaken ? 'Claim link taken back' : headline(move)}${arriving ? `. ${move.eta ?? 'On its way'}` : move.account?.back ? '. Never yours' : ''}`}
          </T>
        </View>
      </View>

      {move.crossing ? (
        <View style={{ marginTop: 20 }}>
          <CrossingCard crossing={move.crossing} from={{ symbol: move.symbol ?? move.coin, network: net?.name ?? '', usd: move.usd }} to={move.to ? short(move.to) : ''} at={move.at} moveId={move.id} sealed={sealed || Boolean(move.hiddenAmount)} />
        </View>
      ) : null}

      {/* A link's receipt is opened for the link: how it stands comes first. */}
      {move.account?.link ? <ChainLinkPanel link={move.account.link} onTake={() => setStep('takeback')} /> : null}
      {MONEY_LIVE && move.who === 'Claim link' && (move.id.startsWith('pay-') || move.id.startsWith('lnk-')) ? (
        <SentLinkPanel
          moveId={move.id}
          onState={(state) => setLinkTaken(state === 'taken')}
          onTake={(l) => {
            setTaking(l);
            setStep('takeback');
          }}
        />
      ) : null}

      <View style={{ marginTop: 26 }}>
        <OthersSee title={linkTaken ? 'What happened' : 'What others see'} front={front} says={linkTaken ? "You took it back, so it's in your private balance again. The link holds nothing now." : whoSees(move)} height={112} />
      </View>

      <View style={{ marginTop: 14 }}>
        <Fact first label="When" value={fullDate(move.at)} />
        <Fact
          label="Coin"
          value={
            <>
              {logo ? <Image source={coinLogo[logo]} style={{ width: 20, height: 20, borderRadius: 10 }} /> : null}
              <T size={14} weight="medium">
                {`${move.symbol ?? move.coin}${net ? ` on ${net.name}` : ''}`}
              </T>
            </>
          }
        />
        {move.kind === 'swap' && move.gave ? <Fact label="Gave" value={sealed ? 'Hidden' : `${move.gave.amount} ${move.gave.symbol}${move.gave.network ? ` on ${move.gave.network}` : ''}`} /> : null}
        {/* A move read from the network's history: its fee isn't known, so there's no line for it. */}
        {fee === null ? null : <Fact label="Fee" value={fee} />}
        {move.account?.got && move.kind !== 'swap' && !sealed && move.account.fee !== 'Free' ? <Fact label="They got" value={move.account.got} /> : null}
        {move.kind === 'cashout' && !sealed && !move.account && !move.crossing?.got ? <Fact label="They got" value={`$${usd(move.usd - cashOutFee(move.usd)).whole}.${usd(move.usd - cashOutFee(move.usd)).cents}`} /> : null}
        {move.note ? <Fact label="Note" value={move.note} /> : null}
        {move.parts ? <Fact label="Payment parts" value={`${move.parts.received} of ${move.parts.count} ${move.parts.complete ? 'confirmed' : 'received so far'}`} /> : null}
        <Fact
          label="Receipt number"
          value={
            <Press haptic="select" hitSlop={10} onPress={() => copy('ref')} accessibilityLabel={copied === 'ref' ? 'Copied' : ref} accessibilityHint="Copies the receipt number" style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <T size={14} weight="medium">
                {copied === 'ref' ? 'Copied' : ref}
              </T>
              <Icon name={copied === 'ref' ? 'check' : 'copy'} size={15} color={p.textSoft} />
            </Press>
          }
        />
        {canProve(move) && (!MONEY_LIVE || money.provePayment) ? <Fact label="Prove this payment" value="" hint="Makes a link that shows this payment and nothing else" onPress={() => setStep(MONEY_LIVE ? 'provepage' : 'prove')} /> : null}
      </View>

      {move.account?.explorer ? <Explorer url={move.account.explorer} /> : null}
      {unsecured && money.autoReceive ? (
        <T size={13} tone="soft" style={{ marginTop: 16 }}>
          Securing it while the app is open.
        </T>
      ) : null}
    </Tray>
  );
}
