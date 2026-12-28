import { useRef, useState } from 'react';
import { View } from 'react-native';
import { formatUnits } from 'viem';
import { commas } from '@/data/amounts';
import { Button } from '@/components/Button';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { useMoney } from '@/money/MoneyProvider';
import type { PaymentRunView } from '@/money/multiSend';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

/** Opening this screen never dispatches a payment. Finishing one requires the slide, each time. */
export function PaymentRecovery({ runs, reload, onClose, onNew, initialProblem }: {
  runs: PaymentRunView[]; initialProblem?: string | null; reload: () => Promise<void>; onClose: () => void; onNew: () => void;
}) {
  const money = useMoney();
  const { prefs } = useSession();
  const p = usePalette();
  const [selected, setSelected] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [problem, setProblem] = useState<string | null>(initialProblem ?? null);
  const [message, setMessage] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [landed, setLanded] = useState(0);
  const act = async (r: PaymentRunView, what: 'finish' | 'cancel' | 'stop') => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setProblem(null); setMessage(null); setLanded(r.landed);
    try {
      if (what === 'finish') {
        if (prefs.faceId && !(await confirmWithBiometrics('Finish this payment'))) return;
        if (!money.resumePayment) throw new Error('Your balance is still opening. Try again in a moment.');
        const done = await money.resumePayment(r.id, setLanded);
        setMessage(done.memosPending ? 'The money is sent. Letting them know is still pending.' : done.stopped ? 'Done.' : 'Sent. The whole payment went through.');
      } else {
        const end = what === 'stop' ? money.stopPayment : money.cancelPayment;
        if (!end) throw new Error('Your balance is still opening. Try again in a moment.');
        await end(r.id);
        setMessage(what === 'stop' ? 'Stopped. The rest is back in your balance.' : 'Cancelled. Nothing was sent.');
      }
      setSelected(null);
    } catch (e) { setProblem(e instanceof Error ? e.message : String(e)); }
    finally {
      await reload().catch(() => setProblem('Could not read your payments. Reopen Send before sending again.'));
      inFlight.current = false; setBusy(false); setAttempt(n => n + 1);
    }
  };
  return <Tray page title={runs.length > 1 ? 'Unfinished payments' : 'Unfinished payment'} stepKey="payment-recovery" onClose={onClose} locked={busy}
    footer={<Button label={runs.length ? 'Make a different payment' : 'Back to Send'} kind="secondary" large busy={busy} onPress={onNew} />}>
    <View style={{ paddingTop: 16, gap: 16 }}>
      {message ? <T size={14} announce>{message}</T> : null}
      {problem ? <T size={14} tone="danger" announce>{problem}</T> : null}
      {runs.map(r => {
        const total = commas(formatUnits(BigInt(r.totalWei), r.decimals));
        const paid = commas(formatUnits(BigInt(r.paidWei), r.decimals));
        const left = commas(formatUnits(BigInt(r.totalWei) - BigInt(r.paidWei), r.decimals));
        const onlyNotes = r.landed === r.count || r.stopped;
        const line = r.conflict
          ? 'Part of this money was spent somewhere else, so the rest can’t go as planned.'
          : r.uncertain
            ? 'One part may still be landing. Finish checks it first, and never pays it twice.'
            : onlyNotes
              ? 'The money is sent. They still need to be told about it.'
              : r.landed > 0
                ? 'It stopped partway.'
                : 'Nothing has been sent yet.';
        return <View key={r.id} style={{ backgroundColor: p.surface, borderRadius: 20, padding: 16, gap: 10 }}>
          <View style={{ gap: 2 }}>
            <T size={22} weight="medium" tight>{r.landed > 0 ? `${paid} of ${total} ${r.symbol} sent` : `${total} ${r.symbol}`}</T>
            <T size={14} tone="soft">{`To ${r.recipient} on ${r.network}`}</T>
          </View>
          <T size={14} tone="soft">{line}</T>
          {r.conflict && !r.stopped ? null : selected === r.id || (busy && runs.length === 1)
            ? <SlideToConfirm key={attempt} label={onlyNotes ? 'Slide to finish' : `Slide to send ${left}`}
                working={busy ? (onlyNotes ? 'Letting them know' : `Sending ${Math.min(landed + 1, r.count)} of ${r.count}`) : undefined}
                onDone={() => { void act(r, 'finish'); }} />
            : <Button label="Finish" busy={busy} onPress={() => setSelected(r.id)} />}
          {r.cancellable ? <Button label="Cancel payment" kind="quiet" busy={busy} onPress={() => { void act(r, 'cancel'); }} />
            : r.stoppable ? <Button label={r.landed > 0 ? 'Stop here, keep the rest' : 'Cancel payment'} kind="quiet" busy={busy} onPress={() => { void act(r, 'stop'); }} /> : null}
        </View>;
      })}
    </View>
  </Tray>;
}
