/**
 * Someone else's payday, for this person to approve: opened from the link they sent. The
 * decision is signed with the Gloam wallet and goes back as a link. Nothing is sent
 * anywhere by itself, and signing moves no money (money/payrollApproval).
 */
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useEffect, useState } from 'react';
import { Share, View } from 'react-native';

import { useAuth } from '@/auth/Auth';
import { Amount } from '@/components/Amount';
import { Button } from '@/components/Button';
import { EndIcon, EndPage, FlatPage } from '@/components/EndPage';
import { Fact } from '@/components/Facts';
import { FreeInput } from '@/components/FreeInput';
import { Lead } from '@/components/Lead';
import { PasteButton } from '@/components/PasteButton';
import { amountIn, PayList } from '@/components/PayList';
import { Waiting } from '@/components/Loaders';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { BIO_NAME } from '@/data/platform';
import { whenOf } from '@/flows/PayrollApprovers';
import { MONEY_NETWORKS, type MoneyNetwork } from '@/money/config';
import { clientFor } from '@/money/deposit';
import { approvalLinkKind, approvalMessage, cleanReason, readRequest, REASON_MAX, replyLink, shortAddr, signDecision, type RunApproval } from '@/money/payrollApproval';
import { shortTag } from '@/money/tag';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { font, usePalette } from '@/theme';

const howMany = (n: number) => (n === 1 ? '1 person' : `${n} people`);

function Address({ label, value, first }: { label: string; value: string; first?: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <Fact
      first={first}
      label={label}
      value={copied ? 'Copied' : shortAddr(value)}
      hint="Copies the whole address"
      onPress={() => {
        void Clipboard.setStringAsync(value);
        void Haptics.selectionAsync();
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
    />
  );
}

/** The way in without a link that opened the app: paste the one they sent. */
export function ApproveEntry({ onLink, onBack, onClose }: { onLink: (text: string) => void; onBack: () => void; onClose: () => void }) {
  const { address } = useAuth();
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Tray
      page
      title="Approve a payday"
      stepKey="approve-entry"
      onClose={onClose}
      onBack={onBack}
      footer={
        <View style={{ gap: 12 }}>
          {problem ? (
            <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
              {problem}
            </T>
          ) : null}
          <View style={{ flexDirection: 'row' }}>
            <PasteButton look="button" label="Paste their link" onText={(t) => (approvalLinkKind(t) === 'approve' ? onLink(t) : setProblem('That isn’t a payday to approve. Copy the whole link they sent.'))} />
          </View>
        </View>
      }>
      <Lead title={'Someone needs\nyour yes'} sub="Copy the link they sent you, then paste it here. You see the payday before you decide." />
      {address ? (
        <>
          <Address first label="Your wallet" value={address} />
          <T size={13} tone="soft" style={{ marginTop: 10 }}>
            They add you with your @name or this address.
          </T>
        </>
      ) : null}
    </Tray>
  );
}

type Coin = { symbol: string; decimals: number; /** Worth a dollar each, so it is shown as one. */ dollar: boolean };
const coinAbi = [
  { type: 'function', name: 'symbol', stateMutability: 'view', inputs: [], outputs: [{ type: 'string' }] },
  { type: 'function', name: 'decimals', stateMutability: 'view', inputs: [], outputs: [{ type: 'uint8' }] },
] as const;

/** What a payday is paid in: a coin the app lists, else what the coin says of itself. Undefined while it is read, null when it can't be. */
function useCoin(net: MoneyNetwork | undefined, asset: string | undefined): Coin | null | undefined {
  const same = (t: { address: string }) => t.address.toLowerCase() === asset?.toLowerCase();
  const dollar = net?.stables.find(same);
  const known = dollar ?? net?.priced.find(same);
  const [read, setRead] = useState<Coin | null | undefined>(undefined);
  const ask = Boolean(net && asset && !known);
  useEffect(() => {
    if (!ask || !net) return;
    let live = true;
    const client = clientFor(net);
    const address = asset as `0x${string}`;
    Promise.all([client.readContract({ address, abi: coinAbi, functionName: 'symbol' }), client.readContract({ address, abi: coinAbi, functionName: 'decimals' })]).then(
      ([symbol, decimals]) => live && setRead({ symbol: symbol.replace(/[^\x21-\x7e]/g, '').slice(0, 12) || 'coins', decimals, dollar: false }),
      () => live && setRead(null),
    );
    return () => {
      live = false;
    };
  }, [ask, net, asset]);
  return known ? { symbol: known.symbol, decimals: known.decimals, dollar: Boolean(dollar) } : read;
}

export function PayrollApprove({ link, onClose, onBack }: { link: string; onClose: () => void; onBack?: () => void }) {
  const p = usePalette();
  const { address, signMessage } = useAuth();
  const { prefs } = useSession();
  const [read] = useState(() => readRequest(link));
  const [step, setStep] = useState<'look' | 'reason' | 'done'>('look');
  const [reason, setReason] = useState('');
  const [signing, setSigning] = useState(false);
  const [turn, setTurn] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const [answer, setAnswer] = useState<RunApproval | null>(null);
  const run = read.ok ? read.request.run : null;
  const net = MONEY_NETWORKS.find((n) => n.chainId === run?.chainId);
  const token = useCoin(net, run?.asset);

  if (!read.ok || !run) return <FlatPage stepKey="approve-bad" title="This link can’t be read" sub={read.ok ? '' : read.message} onClose={onClose} />;
  if (net && token === undefined) {
    return (
      <Tray page title="Approve a payday" stepKey="approve-wait" onClose={onClose}>
        <Waiting label="Reading the coin it is paid in" />
      </Tray>
    );
  }
  if (!net || !token) {
    return (
      <FlatPage
        stepKey="approve-unknown"
        title="This payday can’t be shown"
        sub={net ? `The coin it is paid in couldn’t be read on ${net.name}. Try the link again in a moment.` : 'It is on a network this app doesn’t have. Don’t approve what you can’t see: ask them to pay it from another one.'}
        onClose={onClose}
      />
    );
  }
  const strange = net.pool.toLowerCase() !== run.vault.toLowerCase();
  if (address?.toLowerCase() === run.payer.toLowerCase()) return <FlatPage stepKey="approve-self" title="You are the one paying this" sub="Send the link to whoever approves your paydays. The wallet that pays can’t approve it." onClose={onClose} />;

  const worth = (wei: string) => Number(BigInt(wei)) / 10 ** token.decimals;
  const decide = async (decision: 'approve' | 'reject') => {
    if (!address || !signMessage || signing) return;
    setProblem(null);
    if (prefs.faceId && !(await confirmWithBiometrics(decision === 'approve' ? 'Approve this payday' : 'Send this payday back'))) {
      setProblem(`Not confirmed with ${BIO_NAME}. Try again.`);
      setTurn((t) => t + 1);
      return;
    }
    setSigning(true);
    try {
      setAnswer(await signDecision(approvalMessage({ run, decision, reason, approver: address }), signMessage));
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setStep('done');
    } catch (e) {
      setProblem(e instanceof Error && e.message ? e.message : 'Your wallet couldn’t sign that. Try again.');
      setTurn((t) => t + 1);
    }
    setSigning(false);
  };
  const wrong = problem ? (
    <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
      {problem}
    </T>
  ) : null;

  if (step === 'done' && answer) {
    const yes = answer.decision === 'approve';
    const Page = yes ? EndPage : FlatPage;
    return (
      <Page
        stepKey="approve-done"
        {...(yes ? { front: <EndIcon name="check" /> } : {})}
        title={yes ? 'Approved' : 'Sent back'}
        sub={yes ? `Send your answer to whoever asked, so they can pay. It is good until ${whenOf(answer.expiresAt * 1000)}.` : 'Send your answer to whoever asked, so they know why.'}
        onClose={onClose}
        footer={
          <View style={{ gap: 8 }}>
            <Button label="Close" kind="quiet" onPress={onClose} />
            <Button label="Send my answer" large icon="share" onPress={() => void Share.share({ message: replyLink(answer) }).catch(() => {})} />
          </View>
        }
      />
    );
  }

  if (step === 'reason') {
    return (
      <Tray
        page
        title="Send it back"
        stepKey="approve-reason"
        onClose={onClose}
        onBack={signing ? undefined : () => setStep('look')}
        locked={signing}
        footer={
          <View style={{ gap: 12 }}>
            {wrong}
            <Button label="Sign and send back" large busy={signing} off={!cleanReason(reason)} onPress={() => void decide('reject')} />
          </View>
        }>
        <Lead title="What is wrong?" sub="They see this with your answer." />
        <View style={{ minHeight: 96, borderRadius: 18, backgroundColor: p.surface, paddingHorizontal: 16, paddingVertical: 12 }}>
          <FreeInput
            autoFocus
            multiline
            text={reason}
            maxLength={REASON_MAX}
            onChangeText={setReason}
            placeholder="Robin’s pay looks too high"
            placeholderTextColor={p.textFaint}
            accessibilityLabel="What is wrong"
            style={{ fontFamily: font.regular, fontSize: 16, color: p.text, minHeight: 72 }}
          />
        </View>
      </Tray>
    );
  }

  const title = `${run.title || 'Payday'}, ${howMany(run.people)}`;
  return (
    <Tray
      page
      title="Approve a payday"
      stepKey="approve"
      onClose={onClose}
      onBack={signing ? undefined : onBack}
      locked={signing}
      footer={
        <View style={{ gap: 8 }}>
          {wrong}
          {signing ? null : <Button label="Send it back" kind="quiet" onPress={() => { setProblem(null); setStep('reason'); }} />}
          <SlideToConfirm key={turn} label="Slide to approve" sealing={address && signMessage ? false : 'Opening your wallet'} working={signing ? 'Signing' : undefined} onDone={() => void decide('approve')} />
        </View>
      }>
      {read.lines ? (
        <PayList
          title={title}
          unit={token.dollar ? undefined : token.symbol}
          team={read.lines.map((l, i) => ({ id: `${i}`, name: l.name || 'No name', job: [l.payName ? `@${l.payName}` : l.kind === 'link' ? 'Paid with a link' : '', l.kind === 'link' || !l.recipient ? '' : shortTag(l.recipient, l.payName ? 6 : 8), l.note].filter(Boolean).join(', '), pay: worth(l.amount) }))}
        />
      ) : (
        <View style={{ paddingTop: 18 }}>
          <T size={13} weight="medium" tone="soft">
            {title}
          </T>
          <View style={{ height: 54, justifyContent: 'center', marginTop: 4, marginLeft: -2 }}>
            {token.dollar ? (
              <Amount value={worth(run.total)} size={42} />
            ) : (
              <T size={42} weight="medium" tight numberOfLines={1} adjustsFontSizeToFit>
                {`${amountIn(worth(run.total))} ${token.symbol}`}
              </T>
            )}
          </View>
          <T size={14} tone="soft" style={{ marginTop: 4 }}>
            You see the total, not each payment. Ask them for the list if you want to check it.
          </T>
        </View>
      )}
      <View style={{ marginTop: 14 }}>
        <Address first label="Paid by" value={run.payer} />
        <Fact label="From" value={`${token.symbol} on ${net.name}`} />
        {strange ? <Address label="A vault this app doesn’t use" value={run.vault} /> : null}
        {address ? <Address label="You sign as" value={address} /> : null}
      </View>
      <T size={13} tone="soft" style={{ marginTop: 12 }}>
        Signing moves no money. If anything in the payday changes, it needs you again.
      </T>
    </Tray>
  );
}
