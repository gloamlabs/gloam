/**
 * Proving a payment from its receipt, with real money on (web Prove > Payment):
 * who it is for, the exact amount or only that it was at least the payment, and
 * how long it holds. The proof is made on this phone and shared as a
 * gloam.trade/verify link anyone can check without an account.
 */
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { FreeInput } from '@/components/FreeInput';
import { Lead } from '@/components/Lead';
import { Waiting } from '@/components/Loaders';
import { ProofReady } from '@/components/ProofReady';
import { Segmented } from '@/components/Segmented';
import { SettingRow } from '@/components/SettingRow';
import { T } from '@/components/T';
import { Toggle } from '@/components/Toggle';
import { Tray } from '@/components/Tray';
import { useMoney } from '@/money/MoneyProvider';
import type { PaymentProofOut } from '@/money/proofs';
import { font, usePalette } from '@/theme';

type Days = '1' | '7' | '30';

export function ProvePaymentPage({ moveId, onClose, onBack }: { moveId: string; onClose: () => void; onBack: () => void }) {
  const p = usePalette();
  const { provePayment } = useMoney();
  const [label, setLabel] = useState('');
  const [reveal, setReveal] = useState(false);
  const [days, setDays] = useState<Days>('7');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [made, setMade] = useState<PaymentProofOut | null>(null);

  if (made) return <ProofReady proof={made} onClose={onClose} />;

  const make = async () => {
    if (busy) return;
    if (!provePayment) {
      setProblem('Your balance is still opening. Try again in a moment.');
      return;
    }
    if (!label.trim()) {
      setProblem('Say who this proof is for.');
      return;
    }
    setProblem(null);
    setBusy(true);
    try {
      const expiresAt = Math.floor(Date.now() / 1000) + Number(days) * 24 * 3600;
      const out = await provePayment(moveId, { verifier: label, expiresAt, reveal });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setMade(out);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Tray
      page
      title="Prove this payment"
      stepKey="prove-payment"
      onClose={onClose}
      onBack={onBack}
      locked={busy}
      footer={
        <View style={{ gap: 12 }}>
          {problem ? (
            <T size={14} tone="danger" announce>
              {problem}
            </T>
          ) : null}
          {busy ? <Waiting inline label="Making the proof on this phone" /> : <Button label="Make the proof" large kind={label.trim() ? 'primary' : 'secondary'} onPress={() => void make()} />}
        </View>
      }>
      <Lead title={'Show this payment,\nand nothing else'} sub="That it was made, the date and the network. Never who paid or who got it, or your balance." />
      <View style={{ height: 56, borderRadius: 18, backgroundColor: p.surface, justifyContent: 'center', paddingHorizontal: 16 }}>
        <FreeInput
          text={label}
          editable={!busy}
          onChangeText={(v) => {
            setLabel(v);
            setProblem(null);
          }}
          placeholder="Who is this for? e.g. Acme Bank"
          placeholderTextColor={p.textFaint}
          maxLength={64}
          returnKeyType="done"
          style={{ fontFamily: font.regular, fontSize: 16, color: p.text }}
        />
      </View>
      <View style={{ marginTop: 8 }}>
        <SettingRow first title="Show the exact amount" sub={reveal ? 'They see how much it was' : 'They see it was at least this much'} right={<Toggle value={reveal} onChange={setReveal} label="Show the exact amount" />} />
      </View>
      <View style={{ marginTop: 8, gap: 12 }}>
        <T size={13} tone="soft" style={{ marginBottom: -4 }}>
          Valid for
        </T>
        <Segmented<Days>
          value={days}
          onChange={setDays}
          options={[
            { value: '1', label: '1 day' },
            { value: '7', label: '7 days' },
            { value: '30', label: '30 days' },
          ]}
        />
        <T size={13} tone="soft">
          It shows the payment was made, not that the money is still there.
        </T>
      </View>
    </Tray>
  );
}
