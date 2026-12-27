/**
 * When the team is paid: every month, every two weeks or every week, on a day
 * picked here. The phone reminds; the person still slides to pay.
 */
import { useState } from 'react';
import { View } from 'react-native';

import { Button } from '@/components/Button';
import { Fact } from '@/components/Facts';
import { Lead } from '@/components/Lead';
import { Press } from '@/components/Press';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { WordTabs } from '@/components/WordTabs';
import { addDays, cadenceWords, dayShort, dayWords, isoDay, moved, ordinal, paydayOnOrAfter, paydaysAhead, paydayState, sameDays, toDate, weekdayName, withPaid, type Cadence, type PaydayCalendar } from '@/money/paydayCalendar';
import { finished } from '@/money/payrollBook';
import { allowNotifications } from '@/notify';
import { usePayroll } from '@/payroll';
import { usePalette } from '@/theme';

const KINDS = [
  { value: 'monthly', label: 'Monthly' },
  { value: 'biweekly', label: 'Every two weeks' },
  { value: 'weekly', label: 'Weekly' },
] as const;
const WEEK = [1, 2, 3, 4, 5, 6, 0];

/** One day to pick: its number, or its name. */
function Day({ label, spoken, on, onPress }: { label: string; spoken: string; on: boolean; onPress: () => void }) {
  const p = usePalette();
  return (
    <Press haptic="select" onPress={onPress} accessibilityRole="radio" accessibilityLabel={spoken} accessibilityState={{ checked: on }} style={{ width: `${100 / 7}%`, height: 46, alignItems: 'center', justifyContent: 'center' }}>
      <View style={{ minWidth: 40, height: 40, borderRadius: 20, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? p.text : 'transparent' }}>
        <T size={15} weight="medium" tnum maxFontSizeMultiplier={1.2} style={{ color: on ? p.bg : p.text }}>
          {label}
        </T>
      </View>
    </Press>
  );
}

export function PaydayDays({ onBack, onClose }: { onBack: () => void; onClose: () => void }) {
  const api = usePayroll();
  const { calendar: kept, today, heads } = api;
  const [at] = useState(today);
  // Where a new one starts: the day of the month they were last paid, else the last day.
  const [last] = useState(() => heads.find((h) => finished(h.status) && h.paid > 0));
  const [draft, setDraft] = useState<PaydayCalendar>(() => {
    if (kept) return kept;
    const paid = last ? isoDay(last.createdAt) : null;
    // Already paid today: today's is not owed again.
    return { cadence: { kind: 'monthly', day: paid ? Number(paid.slice(8)) : 31 }, startsOn: at, ...(paid === at ? { paidThrough: paid } : {}), remind: true };
  });
  const [problem, setProblem] = useState<string | null>(null);
  const [working, setWorking] = useState(false);

  const c = draft.cadence;
  const pick = (cadence: Cadence) => {
    setProblem(null);
    setDraft((d) => (sameDays(d.cadence, cadence) ? d : kept && sameDays(kept.cadence, cadence) ? { ...kept, remind: d.remind } : moved(d, cadence, at)));
  };
  const kind = (k: Cadence['kind']) => {
    if (k === c.kind) return;
    if (kept?.cadence.kind === k) return pick(kept.cadence);
    // The same day as the one on the page now, as near as the other kind can say it.
    const next = paydaysAhead(draft, 1)[0];
    pick(k === 'monthly' ? { kind: k, day: Number(next.slice(8)) } : k === 'weekly' ? { kind: k, weekday: toDate(next).getDay() } : { kind: k, from: next >= at && next < addDays(at, 14) ? next : addDays(at, (((toDate(next).getDay() - toDate(at).getDay()) % 7) + 7) % 7) });
  };

  const s = paydayState(draft, at);
  const [often, on] = cadenceWords(c);
  const ahead = paydaysAhead(draft, 2);
  const say = s.late > 0 ? `${dayWords(s.payday, at)} isn’t paid yet.` : s.late === 0 ? 'The next one is today.' : `The next one is ${dayWords(s.payday, at)}${s.late === -1 ? ', tomorrow' : `, in ${-s.late} days`}.`;

  const save = async (next: PaydayCalendar | null) => {
    if (working) return;
    setWorking(true);
    setProblem(null);
    try {
      if (next?.remind && !(await allowNotifications())) {
        setDraft({ ...next, remind: false });
        setProblem('Your phone doesn’t let Gloam notify you. Allow it in your phone’s Settings, or save without a reminder.');
        setWorking(false);
        return;
      }
      await api.saveCalendar(next);
      onBack();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'That could not be saved. Try again.');
      setWorking(false);
    }
  };

  // Every two weeks counts from one of the next fourteen days: which week matters as much as which day.
  const soon = Array.from({ length: 14 }, (_, i) => addDays(at, i));
  const from = c.kind === 'biweekly' ? paydayOnOrAfter(c, at) : null;
  return (
    <Tray
      page
      title="Payday"
      stepKey="pay-when"
      onClose={onClose}
      onBack={onBack}
      footer={
        <View style={{ gap: 8 }}>
          {problem ? (
            <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
              {problem}
            </T>
          ) : null}
          {kept ? <Button label="No set day" kind="quiet" off={working} onPress={() => void save(null)} /> : null}
          <Button label="Save" large busy={working} onPress={() => void save(draft)} />
        </View>
      }>
      <Lead title={`${often},\n${on}`} sub={say} />
      <WordTabs options={KINDS} value={c.kind} onChange={kind} />
      <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', marginHorizontal: -6, marginTop: 6 }}>
        {c.kind === 'monthly'
          ? Array.from({ length: 31 }, (_, i) => i + 1).map((d) => <Day key={d} label={d === 31 ? 'Last' : String(d)} spoken={d === 31 ? 'The last day' : `The ${ordinal(d)}`} on={c.day === d} onPress={() => pick({ kind: 'monthly', day: d })} />)
          : c.kind === 'weekly'
            ? WEEK.map((d) => <Day key={d} label={weekdayName(d).slice(0, 3)} spoken={weekdayName(d)} on={c.weekday === d} onPress={() => pick({ kind: 'weekly', weekday: d })} />)
            : [
                ...soon.slice(0, 7).map((d) => (
                  <View key={`n-${d}`} style={{ width: `${100 / 7}%`, height: 26, alignItems: 'center', justifyContent: 'center' }} accessible={false} importantForAccessibility="no-hide-descendants">
                    <T size={12} tone="soft" maxFontSizeMultiplier={1.2}>
                      {weekdayName(toDate(d).getDay()).slice(0, 3)}
                    </T>
                  </View>
                )),
                ...soon.map((d) => <Day key={d} label={String(Number(d.slice(8)))} spoken={dayWords(d, at)} on={from === d} onPress={() => pick({ kind: 'biweekly', from: d })} />),
              ]}
      </View>
      {c.kind === 'monthly' && (c.day === 29 || c.day === 30) ? (
        <T size={13} tone="soft" style={{ marginTop: 8 }}>
          In a shorter month, on its last day.
        </T>
      ) : null}
      <View style={{ marginTop: 14 }}>
        <Fact
          first
          label="Remind me"
          value={draft.remind ? 'At 9 in the morning' : 'Off'}
          hint="Turns the reminder on or off"
          onPress={() => {
            setProblem(null);
            setDraft((d) => ({ ...d, remind: !d.remind }));
          }}
        />
        {kept ? <Fact label={`Skip ${dayShort(ahead[0])}`} value={`Next ${dayShort(ahead[1])}`} hint="Marks it as done without paying anyone" onPress={() => setDraft((d) => withPaid(d, ahead[0]))} /> : null}
      </View>
      <T size={13} tone="soft" style={{ marginTop: 14 }}>
        You still slide to pay. Nothing is paid by itself.
      </T>
    </Tray>
  );
}
