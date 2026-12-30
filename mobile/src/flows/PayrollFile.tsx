/**
 * The team from a file: pick an Excel or CSV sheet, or paste rows copied from one, check
 * what was read, save. Read on this phone; the file itself goes nowhere (money/payrollFile). Nothing is
 * paid here: the payday is reviewed and approved as always.
 */
import { useState } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { Button } from '@/components/Button';
import { Fact } from '@/components/Facts';
import { Lead } from '@/components/Lead';
import { PasteButton } from '@/components/PasteButton';
import { dollars, PayList } from '@/components/PayList';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { howMany, paidTo } from '@/flows/Payday';
import { PAYROLL_MAX } from '@/money/payroll';
import type { PayrollPerson } from '@/money/payrollBook';
import { chainList } from '@/money/chains/assets';
import type { Place } from '@/money/payroll';
import { matchTeam, readPayrollFile, readPayrollText, type FileList, type ReadList } from '@/money/payrollFile';
import { pickList } from '@/money/pickFile';
import { usePalette } from '@/theme';

const SAMPLE = [
  ['Name', 'Amount', 'Paid to'],
  ['Ada', '1,400', '@ada'],
  ['Ben', '1,800', '@ben'],
  ['Kris', '900', ''],
];

/** What a sheet looks like when it reads: three columns, and the third may be empty. */
function Sample() {
  const p = usePalette();
  return (
    <View accessible accessibilityLabel="A sheet with three columns: Name, Amount and Paid to. Paid to can be empty." style={{ borderRadius: 20, backgroundColor: p.surface, paddingHorizontal: 16, paddingVertical: 4 }}>
      {SAMPLE.map((row, i) => (
        <View key={row[0]} style={{ flexDirection: 'row', minHeight: 44, alignItems: 'center', borderTopWidth: i ? 1 : 0, borderTopColor: p.line }}>
          {row.map((cell, j) => (
            <T key={SAMPLE[0][j]} size={i ? 15 : 13} weight="medium" tone={i ? undefined : 'soft'} numberOfLines={1} style={{ flex: 1, textAlign: j === 0 ? 'left' : 'right' }}>
              {cell}
            </T>
          ))}
        </View>
      ))}
    </View>
  );
}

const NOWHERE: readonly Place[] = [];

export function PayrollFilePage({ team, onSave, onBack, onClose, too = NOWHERE, pick = pickList }: { team: readonly PayrollPerson[]; onSave: (people: PayrollPerson[]) => void; onBack: () => void; onClose: () => void; /** Where else the team can be paid from, so an address there counts. */ too?: readonly Place[]; /** Where the file comes from, for the previews. */ pick?: () => Promise<Uint8Array | null> }) {
  const stack = useWindowDimensions().fontScale >= 1.3;
  const [list, setList] = useState<FileList | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const show = (got: ReadList) => {
    if ('error' in got) setProblem(got.error);
    else setList(got);
  };
  const choose = async () => {
    if (busy) return;
    setProblem(null);
    setBusy(true);
    try {
      const bytes = await pick();
      if (bytes) show(readPayrollFile(bytes, too));
    } catch (e) {
      setProblem(e instanceof Error && /too big/.test(e.message) ? e.message : 'That file couldn’t be opened. If it is in iCloud or Drive, open it there once, then choose it again.');
    }
    setBusy(false);
  };

  if (list) return <Check list={list} team={team} onSave={onSave} onBack={() => setList(null)} onClose={onClose} />;
  return (
    <Tray
      page
      title="Upload a file"
      stepKey="pay-file"
      onClose={onClose}
      onBack={onBack}
      footer={
        <View style={{ gap: 12 }}>
          {problem ? (
            <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
              {problem}
            </T>
          ) : null}
          <View style={stack ? { gap: 10 } : { flexDirection: 'row', gap: 10 }}>
            <PasteButton
              look="button"
              flex={!stack}
              label="Paste rows"
              onText={(t) => {
                setProblem(null);
                show(readPayrollText(t, too));
              }}
            />
            <Button label="Choose a file" flex={!stack} busy={busy} onPress={() => void choose()} />
          </View>
        </View>
      }>
      <Lead title={'Everyone at once,\nfrom a spreadsheet'} sub="Excel or CSV, or the file your payroll app exports. It is read on this phone, and only you can see it." />
      <Sample />
      <T size={13} tone="soft" style={{ marginTop: 14 }}>
        {`Paid to is an @name${too.length ? `, a Gloam address or one on ${chainList(too, 'or')}` : ' or a Gloam address'}. Leave it empty and you get a link to send them.`}
      </T>
    </Tray>
  );
}

/** What was read, before any of it is saved: who, how much, and everyone who was left out with the reason. */
function Check({ list, team, onSave, onBack, onClose }: { list: FileList; team: readonly PayrollPerson[]; onSave: (people: PayrollPerson[]) => void; onBack: () => void; onClose: () => void }) {
  const [{ people, others }] = useState(() => matchTeam(list.rows, team));
  const [stay, setStay] = useState(true);
  const all = [...(stay ? others : []), ...people.map((m) => m.person)];
  const sub = (m: (typeof people)[number]) => (m.twice ? 'In the file twice' : m.was ? `Was ${dollars(Number(m.was))}` : m.isNew && team.length ? `New, ${paidTo(m.person.to).toLowerCase().replace(/^gloam/, 'Gloam')}` : paidTo(m.person.to));
  const over = all.length > PAYROLL_MAX;
  const twice = people.some((m) => m.twice);
  const notes = [
    twice ? 'A name is in the file more than once. Check nobody is paid twice.' : null,
    list.wallets ? `${list.wallets === 1 ? 'A public wallet in the file isn’t' : 'The public wallets in the file aren’t'} used: paying one would show the amount. They get a link instead.` : null,
    list.dollars || !people.length ? null : 'The file names no currency, so these are dollars.',
  ].filter((n) => n !== null);
  return (
    <Tray
      page
      title="Check the list"
      stepKey="pay-file-check"
      onClose={onClose}
      onBack={onBack}
      footer={
        <View style={{ gap: 12 }}>
          {over ? (
            <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
              {`That makes ${all.length} people. A payday takes up to ${PAYROLL_MAX}.`}
            </T>
          ) : null}
          <Button label={people.length ? `Save ${howMany(all.length)}` : 'Nobody to save'} large off={!people.length || over} onPress={() => onSave(all)} />
        </View>
      }>
      {people.length ? (
        <PayList title={`${howMany(people.length)} in the file`} team={people.map((m) => ({ id: m.person.id, name: m.person.name, job: sub(m), pay: Number(m.person.amount) }))} />
      ) : (
        <Lead title="Nobody could be taken from this file" sub="Each row says why below. Fix them in the file, then choose it again." />
      )}
      {notes.map((n) => (
        <T key={n} size={13} tone="soft" style={{ marginTop: 14 }}>
          {n}
        </T>
      ))}
      {others.length && people.length ? (
        <View style={{ marginTop: 14 }}>
          <Fact first label={`${howMany(others.length)} not in the file`} value={stay ? 'Stay on the team' : 'Come off it'} hint="Changes whether they stay" onPress={() => setStay((s) => !s)} />
        </View>
      ) : null}
      {list.left.length ? (
        <View style={{ marginTop: 26, paddingBottom: 12, gap: 14 }}>
          <T size={13} weight="medium">
            {`Left out, ${list.left.length}`}
          </T>
          {list.left.slice(0, 60).map((x) => (
            <View key={`${x.line}`} accessible style={{ gap: 2 }}>
              <T size={15} weight="medium" numberOfLines={1}>
                {x.name}
              </T>
              <T size={13} tone="soft">
                {x.why}
              </T>
            </View>
          ))}
          {list.left.length > 60 ? (
            <T size={13} tone="soft">
              {`And ${list.left.length - 60} more.`}
            </T>
          ) : null}
        </View>
      ) : null}
    </Tray>
  );
}
