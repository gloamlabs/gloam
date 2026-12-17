import { useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { formatUnits } from 'viem';
import { Button } from '@/components/Button';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { useMoney } from '@/money/MoneyProvider';
import type { PaymentRunView } from '@/money/multiSend';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';
import { usePalette } from '@/theme';

/** Opening this screen never dispatches a payment. Each resume requires confirmation. */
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
  const act = async (r: PaymentRunView, cancel = false) => {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setProblem(null); setMessage(null);
    try {
      if (!cancel && prefs.faceId && !(await confirmWithBiometrics('Resume this saved payment'))) return;
      if (cancel) {
        if (!money.cancelPayment) throw new Error('Open your private balance first.');
        await money.cancelPayment(r.id);
        setMessage('Unsent payment cancelled.');
      } else {
        if (!money.resumePayment) throw new Error('Open your private balance first.');
        const done = await money.resumePayment(r.id);
        setMessage(done.memosPending ? 'Payment confirmed. Delivery of the private message is still pending.' : 'Payment and private messages confirmed.');
      }
      setSelected(null);
    } catch (e) { setProblem(e instanceof Error ? e.message : String(e)); }
    finally {
      await reload().catch(() => setProblem('Could not reload recovery. Reopen Send before continuing.'));
      inFlight.current = false; setBusy(false); setAttempt(n => n + 1);
    }
  };
  return <Tray title="Saved payments" stepKey="payment-recovery" onClose={onClose} locked={busy}>
    <ScrollView contentContainerStyle={{ paddingVertical: 16, gap: 16 }}>
      <T size={14} tone="soft">Each part is a separate private payment. Some parts can arrive before the rest.</T>
      <T size={13} tone="soft">Private-message history is checked in batches. If delivery stays pending, resume continues from saved progress.</T>
      {message ? <T size={14} announce>{message}</T> : null}
      {problem ? <T size={14} tone="danger" announce>{problem}</T> : null}
      {runs.map(r => <View key={r.id} style={{ backgroundColor: p.surface, borderRadius: 20, padding: 16, gap: 10 }}>
        <T size={16} weight="medium">{r.recipient}</T>
        <T size={14}>{formatUnits(BigInt(r.paidWei), r.decimals)} of {formatUnits(BigInt(r.totalWei), r.decimals)} {r.symbol} confirmed</T>
        <T size={13} tone="soft">{r.landed} of {r.count} parts · {r.network}</T>
        {r.memosPending > 0 ? <T size={13} tone="soft">{r.memosPending} private {r.memosPending === 1 ? 'message' : 'messages'} still awaiting delivery</T> : null}
        {r.uncertain ? <T size={13} tone="soft">A submitted part is awaiting confirmation. Resume checks it before sending the remaining parts.</T> : null}
        {r.conflict ? <T size={13} tone="danger">An input was spent elsewhere. This payment needs review; do not pay the full amount again.</T> : null}
        {selected === r.id ? <>
          <T size={13}>Resume the saved payment for {formatUnits(BigInt(r.totalWei), r.decimals)} {r.symbol}. Up to {formatUnits(BigInt(r.totalWei) - BigInt(r.paidWei), r.decimals)} {r.symbol} remains unconfirmed. The original inputs and outputs will be used.</T>
          {busy ? <Button label="Checking payment" busy onPress={() => {}} /> : <SlideToConfirm key={attempt} label="Slide to resume" onDone={() => { void act(r); }} />}
        </> : <Button label="Review and resume" kind="secondary" busy={busy} onPress={() => setSelected(r.id)} />}
        {r.cancellable ? <Button label="Cancel unsent payment" kind="quiet" busy={busy} onPress={() => { void act(r, true); }} /> : null}
      </View>)}
      <Button label={runs.length ? 'Make a different payment' : 'Back to Send'} kind="secondary" busy={busy} onPress={onNew} />
    </ScrollView>
  </Tray>;
}
