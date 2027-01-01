import { useEffect, useRef, useState } from 'react';
import { useWindowDimensions, View } from 'react-native';

import { Button } from '@/components/Button';
import { FlatPage } from '@/components/EndPage';
import { Fact } from '@/components/Facts';
import { HoldingRow } from '@/components/HoldingRow';
import { dollars, PayList, type Payee } from '@/components/PayList';
import { Pick, PickIcon } from '@/components/Picks';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { avatars } from '@/data/avatars';
import { MONEY_LIVE } from '@/data/flags';
import { networkNamed } from '@/data/networks';
import { dayLabel } from '@/data/time';
import { howMany, PaydayPage, PaydayReview, paidTo, chainShows } from '@/flows/Payday';
import { PayrollApprovers } from '@/flows/PayrollApprovers';
import { PaydayDays } from '@/flows/PaydayDays';
import { PayrollFilePage } from '@/flows/PayrollFile';
import { PayrollPersonPage } from '@/flows/PayrollPerson';
import { ApproveEntry, PayrollApprove } from '@/flows/PayrollRun';
import { useMoney } from '@/money/MoneyProvider';
import { PAYROLL_MAX, placeAt } from '@/money/payroll';
import { approverLabel } from '@/money/payrollApproval';
import { cadenceShort, dueWords } from '@/money/paydayCalendar';
import { finished, type Payroll, type PayrollPerson, type Team } from '@/money/payrollBook';
import { misfit } from '@/money/payrollChain';
import { tokenLogo } from '@/money/tokenLogo';
import { payFrom, payNetwork, usePayroll, type Cover } from '@/payroll';
import { usePalette } from '@/theme';

/** A made-up team, said to be one on the page. The faces are the app's own drawings. */
export const SAMPLE_TEAM: Payee[] = [
  { face: avatars.yomi, name: 'Yomi', job: 'Design', pay: 1400 },
  { face: avatars.robin, name: 'Robin', job: 'Engineering', pay: 1800 },
  { face: avatars.kris, name: 'Kris', job: 'Support', pay: 900 },
  { face: avatars.romeo, name: 'Romeo', job: 'Growth', pay: 1100 },
];

type Step = 'home' | 'person' | 'file' | 'from' | 'review' | 'past' | 'approvers' | 'approve' | 'when';

/** Payroll: the team, and paying all of them privately with one slide. */
export function PayrollPage({ sealed, answer, onClose, onAdd }: { sealed?: boolean; /** An approver's answer the app was opened with. */ answer?: string; onClose: () => void; /** Adds money. */ onAdd?: () => void }) {
  const p = usePalette();
  // Very large text: one button above the other.
  const stack = useWindowDimensions().fontScale >= 1.3;
  const api = usePayroll();
  const { holdings, readAt } = useMoney();
  const [step, setStep] = useState<Step>('home');
  const [editing, setEditing] = useState<PayrollPerson | null>(null);
  const [past, setPast] = useState<Payroll | null>(null);
  /** A finished payday the person has seen: the team shows again. */
  const [seen, setSeen] = useState<string | null>(null);
  const [cover, setCover] = useState<{ key: string; got: Cover } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** The payday someone else asked this person to approve. */
  const [theirs, setTheirs] = useState<string | null>(null);
  const { team, heads, current } = api;

  // Dollars that can pay: what was picked before, else where the most is that everyone can be paid from.
  const pots = [...holdings.filter((h) => h.vault === 'new' && payFrom(h.chainId, h.symbol)), ...api.pots].sort((a, b) => b.usd - a.usd);
  const best = pots.find((h) => !misfit(team.people, placeAt(h.chainId))) ?? pots[0];
  const picked = team.chainId && team.symbol && payFrom(team.chainId, team.symbol) ? { chainId: team.chainId, symbol: team.symbol } : best ? { chainId: best.chainId, symbol: best.symbol } : null;
  const from = picked ? { ...picked, network: payNetwork(picked.chainId)! } : null;
  const only = placeAt(team.chainId) ?? undefined;
  const too = [...new Set([...(only ? [only] : []), ...api.pots.flatMap((x) => placeAt(x.chainId) ?? [])])];
  const total = team.people.reduce((s, x) => s + Number(x.amount), 0);

  const key = JSON.stringify([from?.chainId, from?.symbol, readAt, api.pots, api.approvers.now.length, team.people.map((x) => [x.id, x.amount, x.to])]);
  const asked = useRef({ cover: api.cover, people: team.people, from });
  useEffect(() => {
    asked.current = { cover: api.cover, people: team.people, from };
  });
  useEffect(() => {
    const q = asked.current;
    if (!q.from || !q.people.length) return;
    let live = true;
    q.cover(q.people, q.from.chainId, q.from.symbol).then((got) => live && setCover({ key, got }), () => {});
    return () => {
      live = false;
    };
  }, [key]);
  const covered = cover?.key === key ? cover.got : null;

  const save = async (next: Team) => {
    setProblem(null);
    try {
      await api.saveTeam(next);
      setStep('home');
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'The team could not be saved.');
      setStep('home');
    }
  };

  // Taken once, when the payday it answers has been read.
  const take = useRef(api.takeAnswer);
  useEffect(() => {
    take.current = api.takeAnswer;
  });
  const ready = api.on && !api.loading;
  const [refused, setRefused] = useState<string | null>(null);
  useEffect(() => {
    if (!answer || !ready) return;
    let live = true;
    take.current(answer).then((got) => live && !got.ok && setRefused(got.message), () => {});
    return () => {
      live = false;
    };
  }, [answer, ready]);
  if (refused) return <FlatPage stepKey="answer-no" title="That answer doesn’t pay this" sub={refused} onClose={() => setRefused(null)} />;

  if (api.gone) {
    return (
      <FlatPage
        title="Your team can’t be opened here"
        sub="It was saved on this phone with a key that is gone, which happens when a phone is restored. Your money is not affected."
        onClose={onClose}
        footer={<Button label="Start a new team" large onPress={() => void api.startOver().catch(() => {})} />}
      />
    );
  }

  // Someone else's payday comes before this person's own: it has nothing to do with it.
  if (step === 'approve') {
    const back = () => {
      setTheirs(null);
      setStep('home');
    };
    return theirs ? <PayrollApprove link={theirs} onClose={back} onBack={() => setTheirs(null)} /> : <ApproveEntry onLink={setTheirs} onBack={back} onClose={onClose} />;
  }
  if (step === 'when') return <PaydayDays onBack={() => setStep('home')} onClose={onClose} />;
  if (step === 'approvers') return <PayrollApprovers onBack={() => setStep('home')} onClose={onClose} />;

  if (step === 'past' && past) return <PaydayPage payday={past} sealed={sealed} onDone={() => setStep('home')} onClose={() => setStep('home')} />;
  if (current && (!finished(current.status) || seen !== current.id)) {
    return (
      <PaydayPage
        payday={current}
        sealed={sealed}
        onClose={onClose}
        onDone={() => {
          setSeen(current.id);
          setStep('home');
        }}
      />
    );
  }

  if (step === 'person') {
    const others = team.people.filter((x) => x.id !== editing?.id);
    return (
      <PayrollPersonPage
        key={editing?.id ?? 'new'}
        person={editing}
        taken={others.map((x) => x.to).filter(Boolean)}
        from={only ? { only } : { too }}
        onClose={() => setStep('home')}
        onBack={() => setStep('home')}
        onRemove={editing ? () => void save({ ...team, people: others }) : undefined}
        onSave={(x) => void save({ ...team, people: editing ? team.people.map((o) => (o.id === x.id ? x : o)) : [...team.people, x] })}
      />
    );
  }

  if (step === 'file') return <PayrollFilePage team={team.people} too={too} onSave={(people) => void save({ ...team, people })} onBack={() => setStep('home')} onClose={onClose} />;

  if (step === 'from') {
    return (
      <Tray page title="Pay from" stepKey="pay-from" onClose={onClose} onBack={() => setStep('home')}>
        <View style={{ paddingTop: 12 }}>
          {pots.map((h) => (
            <HoldingRow
              key={`${h.chainId}:${h.symbol}`}
              logo={tokenLogo(h.symbol)}
              badge={networkNamed(h.network).logo}
              name={h.symbol}
              sub={`On ${h.network}`}
              on={h.chainId === from?.chainId && h.symbol === from?.symbol}
              spoken={sealed ? undefined : dollars(h.usd)}
              right={sealed ? undefined : (
                <T size={15} weight="medium">
                  {dollars(h.usd)}
                </T>
              )}
              onPress={() => void save({ ...team, chainId: h.chainId, symbol: h.symbol })}
            />
          ))}
          <T size={13} tone="soft" style={{ marginTop: 14 }}>
            A payday is paid from one coin on one network. Everyone gets that coin.
          </T>
        </View>
      </Tray>
    );
  }

  if (step === 'review' && from) return <PaydayReview people={team.people} from={from} sealed={sealed} onBack={() => setStep('home')} onClose={onClose} />;

  const add = () => {
    setEditing(null);
    setStep('person');
  };
  if (!team.people.length) {
    return (
      <Tray
        page
        title="Payroll"
        stepKey="payroll"
        onClose={onClose}
        footer={
          <View style={{ gap: 14 }}>
            {problem ?? api.problem ? (
              <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
                {problem ?? api.problem}
              </T>
            ) : (
              <T size={13} tone="soft" style={{ textAlign: 'center' }}>
                An example team.
              </T>
            )}
            {MONEY_LIVE ? <Button label="Approve someone else’s" kind="quiet" onPress={() => setStep('approve')} /> : null}
            {api.on ? (
              <View style={stack ? { gap: 10 } : { flexDirection: 'row', gap: 10 }}>
                <Button label="Upload a file" kind="secondary" flex={!stack} off={api.loading} onPress={() => setStep('file')} />
                <Button label="Add a person" flex={!stack} off={api.loading} onPress={add} />
              </View>
            ) : (
              <Button label={MONEY_LIVE ? 'Your balance is still opening' : 'Runs in the full app'} large off onPress={() => {}} />
            )}
          </View>
        }>
        <PayList title="Friday, 4 people" team={SAMPLE_TEAM} sealed={sealed} note="One slide pays everyone, each with a private payment of their own." />
      </Tray>
    );
  }

  const short = covered && !covered.ok ? (covered.short > 0 ? `You are ${dollars(covered.short)} short on ${from?.network}${'withCost' in covered && covered.withCost ? ', with the network cost' : ''}.` : 'name' in covered ? `Your ${from?.symbol} is in too many small pieces to pay ${covered.name ?? 'the network cost'} in one go.` : 'why' in covered && typeof covered.why === 'string' ? covered.why : null) : null;
  const before = heads.filter((h) => finished(h.status) && h.people > 0).slice(0, 12);
  const needs = !from || (covered && !covered.ok && covered.short > 0);
  return (
    <Tray
      page
      title="Payroll"
      stepKey="payroll-team"
      onClose={onClose}
      footer={
        <View style={{ gap: 12 }}>
          {problem ?? api.problem ?? short ?? (from ? null : 'You have no private dollars to pay from yet.') ? (
            <T size={14} tone={problem ?? api.problem ? 'danger' : 'soft'} announce style={{ textAlign: 'center' }}>
              {problem ?? api.problem ?? short ?? 'You have no private dollars to pay from yet.'}
            </T>
          ) : null}
          {needs && onAdd ? <Button label="Add money" large onPress={onAdd} /> : <Button label="Review payday" large off={!covered?.ok} onPress={() => setStep('review')} />}
        </View>
      }>
      <PayList
        title={`${(api.calendar && dueWords(api.calendar, api.today)) ?? 'Your team'}, ${howMany(team.people.length)}`}
        team={team.people.map((x) => ({ id: x.id, name: x.name, job: paidTo(x.to), pay: Number(x.amount) }))}
        total={total}
        sealed={sealed}
        others={from ? chainShows(from.chainId, (x) => team.people.find((o) => o.id === x.id)?.to.trim()) : undefined}
        onPress={(x) => {
          setEditing(team.people.find((o) => o.id === x.id) ?? null);
          setStep('person');
        }}
        hint="Changes who they are or what they get"
      />
      {team.people.length < PAYROLL_MAX ? <Pick first picture={<PickIcon name="plus" size={40} on={p.surface} />} title="Add a person" spoken="Add a person" onPress={add} right={<View />} /> : null}
      <Pick picture={<PickIcon name="upload" size={40} on={p.surface} />} title="Upload a file" spoken="Upload a file" onPress={() => setStep('file')} right={<View />} />
      <View style={{ marginTop: 10 }}>
        {from ? <Fact label="Pay from" value={`${from.symbol} on ${from.network}`} onPress={pots.length ? () => setStep('from') : undefined} /> : null}
        <Fact label="Payday" value={api.calendar ? cadenceShort(api.calendar.cadence) : 'Set a day'} hint="When your team is paid, and a reminder" onPress={() => setStep('when')} />
        <Fact label="Second approval" value={api.approvers.now.length === 0 ? 'Off' : api.approvers.now.length === 1 ? approverLabel(api.approvers.now[0]) : howMany(api.approvers.now.length)} hint="Someone else signs each payday first" onPress={() => setStep('approvers')} />
        <Fact label="Approve someone else’s" value="Paste" hint="Opens where you paste the link they sent" onPress={() => setStep('approve')} />
      </View>
      {before.length ? (
        <View style={{ marginTop: 26, paddingBottom: 12 }}>
          <T size={13} weight="medium" style={{ marginBottom: 4 }}>
            Paid before
          </T>
          {before.map((h, i) => (
            <Fact
              key={h.id}
              first={i === 0}
              label={dayLabel(h.createdAt)}
              value={sealed ? howMany(h.people) : `${dollars(Number(BigInt(h.totalWei)) / 10 ** h.decimals)} to ${howMany(h.people)}`}
              hint="Opens that payday"
              onPress={() =>
                void api.open(h.id).then((got) => {
                  if (!got) return;
                  setPast(got);
                  setStep('past');
                }, () => {})
              }
            />
          ))}
        </View>
      ) : null}
    </Tray>
  );
}
