import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { Share, View } from 'react-native';

import { Button } from '@/components/Button';
import { FlatPage } from '@/components/EndPage';
import { Fact } from '@/components/Facts';
import { Lines } from '@/components/Lines';
import { dollars, PayList, type Payee } from '@/components/PayList';
import { Press } from '@/components/Press';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { BIO_NAME } from '@/data/platform';
import { dayLabel } from '@/data/time';
import { MONEY_NETWORKS } from '@/money/config';
import { useMoney } from '@/money/MoneyProvider';
import { finished, type Payroll, type PayrollPerson, type PayrollRow } from '@/money/payrollBook';
import type { SentLinkState } from '@/money/spend';
import { usePayroll } from '@/payroll';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';

export const howMany = (n: number) => (n === 1 ? '1 person' : `${n} people`);
export const paidTo = (to: string) => (!to.trim() ? 'Paid with a link' : to.startsWith('@') ? to : 'Gloam address');
const valueOf = (wei: string, decimals: number) => Number(BigInt(wei)) / 10 ** decimals;
const day = (at: number) => {
  const d = dayLabel(at);
  return d === 'Today' || d === 'Yesterday' ? d.toLowerCase() : `on ${d}`;
};
const WEEK = 7 * 24 * 60 * 60_000;

function Problem({ text }: { text: string | null }) {
  return text ? (
    <T size={14} tone="danger" announce style={{ textAlign: 'center' }}>
      {text}
    </T>
  ) : null;
}

/** The last look: everyone, what they get, and one slide for all of it. Every address is checked while it is read. */
export function PaydayReview({ people, from, sealed, onBack, onClose }: { people: PayrollPerson[]; from: { chainId: number; symbol: string; network: string }; sealed?: boolean; onBack: () => void; onClose: () => void }) {
  const { check, start, heads, open } = usePayroll();
  const { prefs } = useSession();
  const [tags, setTags] = useState<Map<string, string> | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [denied, setDenied] = useState(0);
  const [working, setWorking] = useState(false);
  const [turn, setTurn] = useState(0);
  const [recent, setRecent] = useState<Map<string, number>>(new Map());
  const first = useRef({ check, people, open, heads });
  useEffect(() => {
    let live = true;
    first.current.check(first.current.people).then(
      (t) => live && setTags(t),
      (e: unknown) => live && setProblem(e instanceof Error ? e.message : 'Could not check where they are paid.'),
    );
    return () => {
      live = false;
    };
  }, [turn]);
  // Who already had a payday this week, so nobody is paid twice by habit.
  useEffect(() => {
    let live = true;
    const { heads: past, open: read } = first.current;
    void Promise.all(past.filter((h) => Date.now() - h.createdAt < WEEK).slice(0, 5).map((h) => read(h.id).catch(() => null))).then((all) => {
      const at = new Map<string, number>();
      for (const p of all) for (const r of p?.rows ?? []) if (r.state === 'paid') at.set(r.person, Math.max(at.get(r.person) ?? 0, r.paidAt ?? p!.createdAt));
      if (live) setRecent(at);
    });
    return () => {
      live = false;
    };
  }, []);
  const again = people.filter((x) => recent.has(x.id));
  const pay = async () => {
    if (!tags || working) return;
    setProblem(null);
    if (prefs.faceId && !(await confirmWithBiometrics(`Pay ${howMany(people.length)}`))) {
      setDenied((d) => d + 1);
      return;
    }
    setWorking(true);
    try {
      await start(people, tags, from.chainId, from.symbol);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'This payday could not start.');
      setWorking(false);
    }
  };
  return (
    <Tray
      page
      title="Payday"
      stepKey="pay-review"
      onClose={onClose}
      onBack={onBack}
      locked={working}
      footer={
        <View style={{ gap: 12 }}>
          <Problem text={problem ?? (denied > 0 ? `Not confirmed with ${BIO_NAME}. Slide again to try.` : null)} />
          {problem && !tags ? (
            <Button
              label="Check again"
              large
              onPress={() => {
                setProblem(null);
                setTurn((t) => t + 1);
              }}
            />
          ) : (
            <SlideToConfirm key={denied} label={`Slide to pay ${people.length === 1 ? people[0].name : howMany(people.length)}`} sealing={tags ? false : 'Checking where they are paid'} working={working ? 'Starting' : undefined} onDone={() => void pay()} />
          )}
        </View>
      }>
      <PayList
        title={`${howMany(people.length)}, from ${from.symbol} on ${from.network}`}
        team={people.map((x) => ({ id: x.id, name: x.name, job: recent.has(x.id) ? `${paidTo(x.to)}, paid ${day(recent.get(x.id)!)}` : paidTo(x.to), pay: Number(x.amount) }))}
        sealed={sealed}
        note={again.length ? `${again.length === 1 ? `${again[0].name} was` : `${again.length} of them were`} already paid this week.` : people.length === 1 ? 'A private payment. Paying is free.' : 'One after another, each a private payment of its own. Paying is free.'}
      />
    </Tray>
  );
}

const LINES = 36;
const TALL = 56;
/** Each person has their share of the lines, by what they get. */
function shares(rows: readonly { pay: number }[]): number[] {
  const total = rows.reduce((s, r) => s + r.pay, 0) || 1;
  const ends = rows.map((_, i) => rows.slice(0, i + 1).reduce((s, r) => s + r.pay, 0) / total);
  return Array.from({ length: LINES }, (_, i) => Math.max(0, ends.findIndex((e) => (i + 0.5) / LINES <= e)));
}

const STAGE = { names: 'Checking their name', proof: 'Making it private', sending: 'Sending', checking: 'Checking it landed' } as const;
const LINK: Partial<Record<SentLinkState, string>> = { open: 'Link not opened yet', claimed: 'Claimed', taken: 'You took it back' };

/** A payday: being paid, stopped partway, or over. */
export function PaydayPage({ payday: p, sealed, onDone, onClose }: { payday: Payroll; sealed?: boolean; /** Leaves a finished one. */ onDone: () => void; onClose: () => void }) {
  const api = usePayroll();
  const { readAt } = useMoney();
  const live = api.current?.id === p.id;
  const running = live && api.running;
  const over = finished(p.status);
  const [asking, setAsking] = useState<null | 'rest' | PayrollRow>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [links, setLinks] = useState<Map<string, { url: string; state: SentLinkState }>>(new Map());

  const counted = over ? p.rows.filter((r) => r.state === 'paid') : p.rows.filter((r) => r.state !== 'left');
  const paid = p.rows.filter((r) => r.state === 'paid').length;
  const net = MONEY_NETWORKS.find((n) => n.chainId === p.chainId);
  const shown = p.rows.map((r) => ({ id: r.id, name: r.name, job: '', pay: valueOf(r.amountWei, p.decimals) }));
  // Amounts hidden on Home: every line the same, and the same share each.
  const mine = shares(sealed ? shown.map(() => ({ pay: 1 })) : shown);
  const most = Math.max(...shown.map((r) => r.pay), 0) || 1;
  const rowOf = (x: Payee) => p.rows.find((r) => r.id === x.id)!;

  // Their links: read once they are paid, and again when the balance is.
  const wanted = p.rows.filter((r) => r.state === 'paid' && !r.to).map((r) => r.id).join();
  const ask = useRef(api.link);
  const rows = useRef(p.rows);
  useEffect(() => {
    ask.current = api.link;
    rows.current = p.rows;
  });
  useEffect(() => {
    if (!wanted) return;
    let on = true;
    void (async () => {
      for (const id of wanted.split(',')) {
        const got = await ask.current(rows.current.find((r) => r.id === id)!).catch(() => null);
        if (!on) return;
        if (got) setLinks((m) => new Map(m).set(id, got));
      }
    })();
    return () => {
      on = false;
    };
  }, [wanted, readAt]);

  // The success tap, once, for a payday that ends while it is looked at.
  const was = useRef(p.status);
  useEffect(() => {
    if (was.current === 'running' && p.status === 'done') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    was.current = p.status;
  }, [p.status]);

  const status = (x: Payee) => {
    const r = rowOf(x);
    if (r.state === 'paid') return r.to ? 'Paid' : (LINK[links.get(r.id)?.state ?? 'unknown'] ?? 'Link ready');
    if (r.state === 'left') return r.doneWei ? `${dollars(valueOf(r.doneWei, p.decimals))} paid, then left out` : 'Not paid';
    if (running && api.now?.row === r.id) return STAGE[api.now.stage];
    return r.state === 'paying' && !running ? 'Started, not finished' : 'Waiting';
  };
  const right = (x: Payee) => {
    if (rowOf(x).state === 'left')
      return (
        <T size={15} weight="medium" tone="faint" accessible={false} importantForAccessibility="no">
          {dollars(x.pay)}
        </T>
      );
    const link = links.get(x.id!);
    if (!link || (link.state !== 'open' && link.state !== 'unknown')) return undefined;
    return (
      <Press haptic="select" onPress={() => void Share.share({ message: link.url }).catch(() => {})} accessibilityLabel={`Share the link for ${x.name}`} style={{ minHeight: 44, justifyContent: 'center' }}>
        <T size={15} weight="medium">
          Share link
        </T>
      </Press>
    );
  };
  const list = () => {
    const cell = (v: string) => `"${(/^[=+\-@]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`;
    const lines = p.rows.filter((r) => r.state === 'paid').map((r) => [r.name, r.to || 'Claim link', valueOf(r.amountWei, p.decimals).toFixed(2), p.symbol, net?.name ?? '', new Date(r.paidAt ?? p.createdAt).toISOString().slice(0, 10)].map(cell).join(','));
    return ['Name,Paid to,Amount,Coin,Network,Date', ...lines].join('\n');
  };
  const leave = async (who: 'rest' | PayrollRow) => {
    setWorking(true);
    setProblem(null);
    try {
      await api.leave(who === 'rest' ? 'rest' : who.id);
      setAsking(null);
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'That did not work. Try again.');
    }
    setWorking(false);
  };

  if (asking) {
    const left = p.rows.filter((r) => r.state === 'waiting' || r.state === 'paying').length;
    const one = asking !== 'rest';
    return (
      <FlatPage
        stepKey="pay-leave"
        title={one ? `Leave ${asking.name} out?` : 'End this payday?'}
        sub={one ? 'They won’t be paid this time. You can pay them on their own whenever you like.' : `${howMany(left)} won’t be paid. Whoever was paid stays paid.`}
        onClose={() => setAsking(null)}
        footer={
          <View style={{ gap: 8 }}>
            <Problem text={problem} />
            <Button label={one ? 'Keep them in' : 'Go back'} kind="quiet" onPress={() => { setProblem(null); setAsking(null); }} />
            <Button label={working ? 'One moment' : one ? 'Leave out' : 'End it here'} large off={working} onPress={() => void leave(asking)} />
          </View>
        }
      />
    );
  }

  const title = running
    ? `Paying ${Math.min(paid + 1, counted.length)} of ${counted.length}`
    : p.status === 'done'
      ? `Paid, ${paid === p.rows.length && paid > 1 ? `all ${howMany(paid)}` : howMany(paid)}`
      : p.status === 'ended'
        ? `Ended with ${paid} of ${p.rows.length} paid`
        : `Stopped with ${paid} of ${counted.length} paid`;
  return (
    <Tray
      page
      title="Payday"
      stepKey={over ? 'pay-over' : 'pay-run'}
      onClose={over ? onDone : onClose}
      footer={
        over ? (
          <Button label="Done" large onPress={onDone} />
        ) : running ? (
          <View style={{ gap: 12 }}>
            <T size={13} tone="soft" style={{ textAlign: 'center' }}>
              Keep Gloam open while it pays.
            </T>
            <Button label={api.stopping ? 'Stopping after this one' : 'Stop after this one'} large kind="secondary" off={api.stopping} onPress={api.stop} />
          </View>
        ) : (
          <View style={{ gap: 8 }}>
            <Problem text={p.why ?? api.problem} />
            <Button label="End it here" kind="quiet" onPress={() => setAsking('rest')} />
            <Button label="Carry on" large onPress={api.carryOn} />
          </View>
        )
      }>
      <PayList
        title={title}
        total={counted.reduce((s, r) => s + valueOf(r.amountWei, p.decimals), 0)}
        team={shown}
        sealed={sealed}
        sub={status}
        right={right}
        under={
          <View style={{ marginTop: 14, marginBottom: 8 }}>
            <Lines heights={mine.map((i) => (sealed ? TALL / 2 : 14 + (TALL - 14) * (shown[i].pay / most)))} lit={(i) => p.rows[mine[i]].state === 'paid'} height={TALL} />
          </View>
        }
        onPress={running || over ? undefined : (x) => setAsking(rowOf(x))}
        can={(x) => rowOf(x).state === 'waiting' || rowOf(x).state === 'paying'}
        hint="Leaves them out"
      />
      {over ? (
        <View style={{ marginTop: 10 }}>
          <Fact label="From" value={`${p.symbol} on ${net?.name ?? 'another network'}`} />
          {paid ? <Fact label="For your accountant" value="Share the list" onPress={() => void Share.share({ message: list() }).catch(() => {})} /> : null}
        </View>
      ) : null}
    </Tray>
  );
}
