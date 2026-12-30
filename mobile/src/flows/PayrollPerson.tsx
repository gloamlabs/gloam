import { useState } from 'react';
import { View, type TextInputProps } from 'react-native';

import { AmountPage } from '@/components/AmountPage';
import { Button } from '@/components/Button';
import { FreeInput } from '@/components/FreeInput';
import { PasteButton } from '@/components/PasteButton';
import { Pick } from '@/components/Picks';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { Face } from '@/flows/SendFlow';
import { isSolanaPayee, newPersonId, payToProblem, weiOf } from '@/money/payroll';
import type { PayrollPerson } from '@/money/payrollBook';
import { personLabel, usePeople } from '@/people';
import { font, usePalette } from '@/theme';

function Field({ label, paste, version = 0, ...input }: { label: string; paste?: (text: string) => void; /** Goes up when the words were put in for the person, so the field shows them. */ version?: number } & Omit<Parameters<typeof FreeInput>[0], 'style'> & Pick2) {
  const p = usePalette();
  return (
    <View style={{ gap: 6 }}>
      <T size={13} weight="medium" tone="soft">
        {label}
      </T>
      <View style={{ minHeight: 52, borderRadius: 18, backgroundColor: p.surface, paddingLeft: 16, paddingRight: paste ? 10 : 16, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <FreeInput
          key={version}
          autoCorrect={false}
          autoComplete="off"
          importantForAutofill="no"
          placeholderTextColor={p.textFaint}
          accessibilityLabel={label}
          {...input}
          style={{ flex: 1, fontFamily: font.regular, fontSize: 16, color: p.text }}
        />
        {paste ? <PasteButton onText={paste} /> : null}
      </View>
    </View>
  );
}
type Pick2 = globalThis.Pick<TextInputProps, 'placeholder'>;

/** One person on the team: who they are and where they are paid, then how much. */
export function PayrollPersonPage({ person, taken, solana, onSave, onRemove, onClose, onBack }: { person: PayrollPerson | null; /** Where the others on the team are paid. */ taken: readonly string[]; /** The team can be paid from Solana too, or (`only`) it is. */ solana?: 'too' | 'only'; onSave: (p: PayrollPerson) => void; onRemove?: () => void; onClose: () => void; onBack: () => void }) {
  const people = usePeople();
  const [step, setStep] = useState<'who' | 'amount'>('who');
  const [name, setName] = useState(person?.name ?? '');
  const [to, setTo] = useState(person?.to ?? '');
  const [note, setNote] = useState(person?.note ?? '');
  const [amount, setAmount] = useState(person?.amount ?? '');
  const [version, setVersion] = useState(0);
  const [wrong, setWrong] = useState<string | null>(null);
  const others = taken.map((t) => t.toLowerCase());
  // Everyone saved there is an @name or a Gloam address, which Solana can't pay yet.
  const known = person || to || solana === 'only' ? [] : people.saved.filter((s) => !others.includes(s.toLowerCase())).slice(0, 6);
  const put = (text: string, called?: string) => {
    setTo(text.trim());
    if (called && !name.trim()) setName(called);
    setWrong(null);
    setVersion((v) => v + 1);
  };
  const next = () => {
    const why = !name.trim() ? 'Give them a name you will recognise.' : payToProblem(to, solana) ?? (to.trim() && others.includes(to.trim().toLowerCase()) ? 'Someone else on the team is already paid there.' : null);
    setWrong(why);
    if (!why) setStep('amount');
  };

  if (step === 'amount') {
    return (
      <AmountPage
        title={name.trim()}
        stepKey="pay-amount"
        onClose={onClose}
        onBack={() => setStep('who')}
        typed={amount}
        onType={setAmount}
        line="Each payday. They get all of it."
        label="Save"
        ready={weiOf(amount.replace(/\.$/, ''), 6) !== null}
        onNext={() => onSave({ id: person?.id ?? newPersonId(), name: name.trim(), to: to.trim(), amount: amount.replace(/\.$/, ''), ...(to.trim() && note.trim() ? { note: note.trim() } : {}) })}
      />
    );
  }
  return (
    <Tray
      page
      title={person ? person.name : 'Add a person'}
      stepKey="pay-who"
      onClose={onClose}
      onBack={onBack}
      footer={
        <View style={{ gap: 8 }}>
          {wrong ? (
            <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
              {wrong}
            </T>
          ) : null}
          {onRemove ? <Button label="Take off the team" kind="quiet" onPress={onRemove} /> : null}
          <Button label="Next" large kind={name.trim() ? 'primary' : 'secondary'} onPress={next} />
        </View>
      }>
      <View style={{ paddingTop: 18, gap: 18 }}>
        <Field label="Name" text={name} version={version} autoFocus={!person} maxLength={40} onChangeText={setName} placeholder="Ada" autoCapitalize="words" returnKeyType="next" />
        <View style={{ gap: 8 }}>
          <Field label="Paid to" text={to} version={version} paste={to ? undefined : (t) => put(t)} onChangeText={(t) => { setTo(t); setWrong(null); }} placeholder={solana === 'only' ? 'Solana address' : '@name or Gloam address'} autoCapitalize="none" spellCheck={false} />
          <T size={13} tone="soft">
            Leave it empty and you get a link to send them. The money waits inside it.
          </T>
        </View>
        {/* A claim link carries no message, and nor does a payment on Solana. */}
        {to.trim() && solana !== 'only' && !isSolanaPayee(to) ? <Field label="Note, only they see it" text={note} version={version} maxLength={120} onChangeText={setNote} placeholder="December" autoCapitalize="sentences" /> : null}
        {known.length ? (
          <View>
            <T size={13} weight="medium" tone="soft">
              People you saved
            </T>
            {known.map((s) => (
              <Pick key={s} first picture={<Face to={s} size={40} />} title={personLabel(s)} spoken={`Add ${personLabel(s)}`} onPress={() => put(s, s.startsWith('@') ? s.charAt(1).toUpperCase() + s.slice(2) : undefined)} right={<View />} />
            ))}
          </View>
        ) : null}
      </View>
    </Tray>
  );
}
