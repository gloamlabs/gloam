import { useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { FreeInput } from '@/components/FreeInput';
import { Lead } from '@/components/Lead';
import { PasteButton } from '@/components/PasteButton';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { dayLabel } from '@/data/time';
import { Avatar } from '@/flows/SendFlow';
import { approverKey, approverLabel, approverWallet, MAX_APPROVERS, shortAddr, type Approver } from '@/money/payrollApproval';
import { usePayroll } from '@/payroll';
import { font, usePalette } from '@/theme';

const clockOf = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const whenOf = (at: number) => `${dayLabel(at)}, ${clockOf(at)}`;

/** Who signs a payday before it is paid. Adding the first counts at once; after that every change waits a day. */
export function PayrollApprovers({ onBack, onClose }: { onBack: () => void; onClose: () => void }) {
  const p = usePalette();
  const { approvers, addApprover, removeApprover, keepApprovers } = usePayroll();
  const [typed, setTyped] = useState('');
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const some = approvers.now.length > 0;
  const act = async (job: () => Promise<string | null | void>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const why = await job();
      if (why) setProblem(why);
      else {
        setTyped('');
        setVersion((v) => v + 1);
      }
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'That could not be saved. Try again.');
    }
    setBusy(false);
  };
  const row = (a: Approver) => {
    const going = approvers.changesAt !== null && !approvers.next.some((x) => approverKey(x) === approverKey(a));
    const coming = !approvers.now.some((x) => approverKey(x) === approverKey(a));
    const name = approverLabel(a);
    return (
      <View key={approverKey(a)} style={{ height: 64, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <Avatar name={a.kind === 'name' ? a.name : approverWallet(a).slice(2)} size={40} />
        <View style={{ flex: 1 }}>
          <T size={15} weight="medium" numberOfLines={1}>
            {name}
          </T>
          <T size={13} tone="soft">
            {going ? 'Leaves the list then' : coming ? 'Joins the list then' : a.kind === 'name' ? shortAddr(a.holder) : 'Can approve'}
          </T>
        </View>
        {going ? null : (
          <Press haptic="select" disabled={busy} onPress={() => void act(() => removeApprover(a))} accessibilityLabel={`Take ${name} off the list`} style={{ minHeight: 44, justifyContent: 'center' }}>
            <T size={14} weight="medium" tone="soft">
              Remove
            </T>
          </Press>
        )}
      </View>
    );
  };
  const everyone = [...approvers.now, ...approvers.next.filter((a) => !approvers.now.some((x) => approverKey(x) === approverKey(a)))];
  return (
    <Tray
      page
      title="Second approval"
      stepKey="pay-approvers"
      onClose={onClose}
      onBack={onBack}
      footer={
        <View style={{ gap: 12 }}>
          {problem ? (
            <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
              {problem}
            </T>
          ) : null}
          <Button label={some ? 'Add them too' : 'Add them'} large busy={busy} off={!typed.trim() || approvers.next.length >= MAX_APPROVERS} onPress={() => void act(() => addApprover(typed))} />
        </View>
      }>
      <Lead title={some ? 'Nothing is paid\nuntil one says yes' : 'Who else signs\na payday?'} sub="They look at it on their own phone or computer and sign. It moves no money, and costs nothing." />
      {everyone.map(row)}
      {approvers.changesAt !== null ? (
        <View style={{ marginTop: 6, marginBottom: 8, borderRadius: 20, backgroundColor: p.surface, padding: 16, gap: 10 }}>
          <T size={14}>{`This changes ${whenOf(approvers.changesAt)}. The wait is there so nobody can drop the rule and pay at once.`}</T>
          <Press haptic="select" disabled={busy} onPress={() => void act(keepApprovers)} accessibilityLabel="Keep the list as it is" style={{ minHeight: 32, justifyContent: 'center', alignSelf: 'flex-start' }}>
            <T size={14} weight="medium">
              Keep it as it is
            </T>
          </Press>
        </View>
      ) : null}
      <View style={{ marginTop: some ? 12 : 0, minHeight: 56, borderRadius: 18, backgroundColor: p.surface, paddingLeft: 16, paddingRight: 10, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <FreeInput
          key={version}
          text={typed}
          onChangeText={(t) => {
            setTyped(t);
            setProblem(null);
          }}
          placeholder="@name or wallet address"
          placeholderTextColor={p.textFaint}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          importantForAutofill="no"
          spellCheck={false}
          returnKeyType="done"
          accessibilityLabel="Their @name or wallet address"
          style={{ flex: 1, minHeight: 56, fontFamily: font.regular, fontSize: 16, color: p.text }}
        />
        {typed ? null : (
          <PasteButton
            onText={(t) => {
              setTyped(t);
              setProblem(null);
              setVersion((v) => v + 1);
            }}
          />
        )}
      </View>
      <T size={13} tone="soft" style={{ marginTop: 14 }}>
        This phone keeps the rule. It isn’t a lock on the money, and gloam.trade keeps a list of its own.
      </T>
    </Tray>
  );
}
