/**
 * Someone else's payday, for this person to approve: opened from the link they sent. The
 * decision is signed with the Gloam wallet and goes back as a link. Nothing is sent
 * anywhere by itself, and signing moves no money (money/payrollApproval).
 */
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Share, TextInput, View } from 'react-native';

import { useAuth } from '@/auth/Auth';
import { Amount } from '@/components/Amount';
import { Button } from '@/components/Button';
import { EndIcon, EndPage, FlatPage } from '@/components/EndPage';
import { Fact } from '@/components/Facts';
import { Lead } from '@/components/Lead';
import { PasteButton } from '@/components/PasteButton';
import { PayList } from '@/components/PayList';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { BIO_NAME } from '@/data/platform';
import { whenOf } from '@/flows/PayrollApprovers';
import { openPage } from '@/links/page';
import { MONEY_NETWORKS } from '@/money/config';
import { approvalLinkKind, approvalMessage, cleanReason, readRequest, REASON_MAX, replyLink, shortAddr, signDecision, type RunApproval } from '@/money/payrollApproval';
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

  if (!read.ok) return <FlatPage stepKey="approve-bad" title="This link can’t be read" sub={read.message} onClose={onClose} />;
  const { run } = read.request;
  const net = MONEY_NETWORKS.find((n) => n.chainId === run.chainId);
  const token = net?.stables.find((t) => t.address.toLowerCase() === run.asset.toLowerCase());
  const known = net && token && net.pool.toLowerCase() === run.vault.toLowerCase();
  if (!known) {
    return (
      <FlatPage
        stepKey="approve-web"
        title="Open this one on gloam.trade"
        sub="It is paid from a vault or in a coin this app doesn’t show."
        onClose={onClose}
        footer={<Button label="Open it there" large external onPress={() => void openPage(link)} />}
      />
    );
  }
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
          <TextInput
            maxFontSizeMultiplier={1.5}
            autoFocus
            multiline
            value={reason}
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
          team={read.lines.map((l, i) => ({ id: `${i}`, name: l.name || 'No name', job: [l.payName ? `@${l.payName}` : l.kind === 'link' ? 'Paid with a link' : 'Gloam address', l.note].filter(Boolean).join(', '), pay: worth(l.amount) }))}
        />
      ) : (
        <View style={{ paddingTop: 18 }}>
          <T size={13} weight="medium" tone="soft">
            {title}
          </T>
          <View style={{ height: 54, justifyContent: 'center', marginTop: 4, marginLeft: -2 }}>
            <Amount value={worth(run.total)} size={42} />
          </View>
          <T size={14} tone="soft" style={{ marginTop: 4 }}>
            You see the total, not each payment. Ask them for the list if you want to check it.
          </T>
        </View>
      )}
      <View style={{ marginTop: 14 }}>
        <Address first label="Paid by" value={run.payer} />
        <Fact label="From" value={`${token.symbol} on ${net.name}`} />
        {address ? <Address label="You sign as" value={address} /> : null}
      </View>
      <T size={13} tone="soft" style={{ marginTop: 12 }}>
        Signing moves no money. If anything in the payday changes, it needs you again.
      </T>
    </Tray>
  );
}
