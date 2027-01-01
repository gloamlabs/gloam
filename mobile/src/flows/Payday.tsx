import * as Haptics from 'expo-haptics';
import { useEffect, useRef, useState } from 'react';
import { Share, useWindowDimensions, View } from 'react-native';

import { Button } from '@/components/Button';
import { FlatPage } from '@/components/EndPage';
import { Fact } from '@/components/Facts';
import { Lines } from '@/components/Lines';
import { dollars, PayList, type Payee } from '@/components/PayList';
import { PasteButton } from '@/components/PasteButton';
import { Press } from '@/components/Press';
import { SlideToConfirm } from '@/components/Slide';
import { T } from '@/components/T';
import { Tray } from '@/components/Tray';
import { BIO_NAME } from '@/data/platform';
import { dayLabel } from '@/data/time';
import { shortAddress } from '@/money/chains/rules';
import { useMoney } from '@/money/MoneyProvider';
import { placeAt, placeName, placeOf } from '@/money/payroll';
import { approverLabel } from '@/money/payrollApproval';
import { dayWords, likelyFor, paydayState } from '@/money/paydayCalendar';
import { finished, wentOut, type Payroll, type PayrollPerson, type PayrollRow } from '@/money/payrollBook';
import type { SentLinkState } from '@/money/spend';
import { BooksPage } from '@/flows/BooksPage';
import { whenOf } from '@/flows/PayrollApprovers';
import { payNetwork, usePayroll, type ApprovalState, type Checked } from '@/payroll';
import { confirmWithBiometrics } from '@/security/biometrics';
import { useSession } from '@/session';

export const howMany = (n: number) => (n === 1 ? '1 person' : `${n} people`);
export function paidTo(to: string): string {
  const place = placeOf(to);
  return !to.trim() ? 'Paid with a link' : place ? `${placeName(place)} address` : to.startsWith('@') ? to : 'Gloam address';
}
/** What everyone else sees of a payday from Solana or Starknet, which hide less than a vault does. Nothing for the others. `first`: who is paid on Starknet for the first time, once that is known. */
export function chainShows(chainId: number, at: (x: Payee) => string | undefined, first?: readonly string[]) {
  const place = placeAt(chainId);
  if (!place) return undefined;
  const account = (x: Payee) => ((a) => (a ? shortAddress(a) : 'A one-time account'))(at(x));
  if (place === 'solana') return { who: account, note: 'Your account and theirs. Not the coin, not how much.' };
  if (!first) return { who: account, upTo: true, note: 'The account of anyone you pay for the first time. Never yours, never how much.' };
  const shows = (x: Payee) => !at(x) || first.includes(x.id!);
  return { who: (x: Payee) => (shows(x) ? account(x) : 'Not shown'), shown: shows, note: 'Accounts you pay for the first time. Never yours, never how much.' };
}
/** From a vault, once its gas is paid for: the one thing anyone can read. */
export const COST_SHOWS = 'No names, no amounts, and nothing that says who paid. Only the network cost shows, as a payment to Gloam.';
/** What a payday shows and costs, before the slide. */
function about(place: ReturnType<typeof placeAt>, people: number, checked: Checked | null): string {
  if (place === 'solana') return 'Your Solana account and theirs show on chain. The coin and the amounts do not. Paying is free.';
  if (!place) return people === 1 ? 'A private payment.' : 'One after another, each a private payment of its own.';
  if (!checked?.fee) return 'Starknet never shows how much, or who paid.';
  const n = checked.first?.length ?? 0;
  const seen = n === 0 ? 'Nothing on chain shows who is paid at an address, or how much.' : `${n === 1 ? 'One of them is' : `${n} of them are`} paid here for the first time, which shows their account on chain, never how much.`;
  return `${seen} Gloam’s fee is about ${dollars(checked.fee.all)}, on top.`;
}
const valueOf = (wei: string, decimals: number) => Number(BigInt(wei)) / 10 ** decimals;
const onDay = (at: number) => {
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
  const { check, start, heads, open, approvers, calendar, today } = usePayroll();
  // The day of the calendar this one is for, unless the person says it is an extra.
  const day = calendar ? paydayState(calendar, today).payday : null;
  const [extra, setExtra] = useState(() => !calendar || !likelyFor(calendar, today));
  // Someone else has to say yes first: this slide only asks them.
  const asks = approvers.now.length > 0;
  const them = approvers.now.length === 1 ? approverLabel(approvers.now[0]) : 'an approver';
  const { prefs } = useSession();
  const [checked, setChecked] = useState<Checked | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [denied, setDenied] = useState(0);
  const [working, setWorking] = useState(false);
  const [turn, setTurn] = useState(0);
  const [recent, setRecent] = useState<Map<string, number>>(new Map());
  const first = useRef({ check, people, from, open, heads });
  useEffect(() => {
    let live = true;
    const q = first.current;
    q.check(q.people, q.from.chainId, q.from.symbol).then(
      (t) => live && setChecked(t),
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
  // From a vault it is paid first, on top. Solana's is free, and Starknet's is Gloam's fee (about).
  const cost = placeAt(from.chainId) ? null : !checked ? 'Checking' : checked.cost ? `${dollars(valueOf(checked.cost.wei, checked.cost.decimals))} on top` : 'Free';
  const pay = async () => {
    if (!checked || working) return;
    setProblem(null);
    if (prefs.faceId && !(await confirmWithBiometrics(asks ? `Ask ${them} to approve` : `Pay ${howMany(people.length)}`))) {
      setDenied((d) => d + 1);
      return;
    }
    setWorking(true);
    try {
      await start(people, checked, from.chainId, from.symbol, day && !extra ? day : undefined);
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
          {problem && !checked ? (
            <Button
              label="Check again"
              large
              onPress={() => {
                setProblem(null);
                setTurn((t) => t + 1);
              }}
            />
          ) : (
            <SlideToConfirm key={denied} label={asks ? `Slide to ask ${them}` : `Slide to pay ${people.length === 1 ? people[0].name : howMany(people.length)}`} sealing={checked ? false : 'Checking where they are paid'} working={working ? 'Starting' : undefined} onDone={() => void pay()} />
          )}
        </View>
      }>
      <PayList
        title={`${howMany(people.length)}, from ${from.symbol} on ${from.network}`}
        team={people.map((x) => ({ id: x.id, name: x.name, job: recent.has(x.id) ? `${paidTo(x.to)}, paid ${onDay(recent.get(x.id)!)}` : paidTo(x.to), pay: Number(x.amount) }))}
        sealed={sealed}
        others={chainShows(from.chainId, (x) => people.find((o) => o.id === x.id)?.to.trim(), checked?.first)}
        othersNote={checked?.cost ? COST_SHOWS : undefined}
        note={again.length ? `${again.length === 1 ? `${again[0].name} was` : `${again.length} of them were`} already paid this week.` : asks ? `Nothing is paid until ${them} approves it.` : about(placeAt(from.chainId), people.length, checked)}
      />
      {cost || day ? (
        <View style={{ marginTop: 10 }}>
          {cost ? <Fact label="Network cost" value={cost} /> : null}
          {day ? <Fact label="Payday" value={extra ? 'An extra one' : dayWords(day, today)} hint={extra ? `Counts it as ${dayWords(day, today)}` : 'Leaves that payday still to pay'} onPress={() => setExtra((v) => !v)} /> : null}
        </View>
      ) : null}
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

const STAGE = { names: 'Checking their name', link: 'Opening their link', proof: 'Making it private', sending: 'Sending', checking: 'Checking it landed' } as const;
const LINK: Partial<Record<SentLinkState, string>> = { open: 'Link not opened yet', claimed: 'Claimed', taken: 'You took it back' };

/** A second person's yes: the link to them, their answer back, and only then the slide that pays. */
function Approval({ state, why, people, onEnd }: { state: ApprovalState; /** Why it stopped, when that wasn't the approval. */ why?: string; people: number; onEnd: () => void }) {
  const api = usePayroll();
  const { prefs } = useSession();
  const [problem, setProblem] = useState<string | null>(null);
  const [each, setEach] = useState(false);
  const [turn, setTurn] = useState(0);
  const [busy, setBusy] = useState(false);
  const act = async (job: () => Promise<string | null>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    setProblem(await job().catch((e: unknown) => (e instanceof Error ? e.message : 'That did not work. Try again.')));
    setBusy(false);
  };
  const link = state.k === 'waiting' ? api.approvalLink(each) : null;
  // Very large text: one button above the other.
  const stack = useWindowDimensions().fontScale >= 1.3;
  const pay = async () => {
    setProblem(null);
    if (prefs.faceId && !(await confirmWithBiometrics(`Pay ${howMany(people)}`))) {
      setProblem(`Not confirmed with ${BIO_NAME}. Slide again to try.`);
      setTurn((t) => t + 1);
      return;
    }
    api.carryOn();
  };
  return (
    <View style={{ gap: 10 }}>
      <Problem text={problem ?? (state.k === 'ask' || state.k === 'unread' ? state.why : state.k === 'approved' ? (why ?? null) : null) ?? api.problem} />
      {state.k === 'waiting' ? (
        <>
          <Fact label="They see" value={each ? 'Each payment' : 'The total'} hint="Changes what the link shows them" onPress={() => setEach((v) => !v)} />
          {link && link.length > 4000 ? (
            <T size={13} tone="soft">
              A long link. Some chat apps cut it short; an email doesn’t.
            </T>
          ) : null}
        </>
      ) : null}
      {state.k === 'approved' ? (
        <T size={13} tone="soft" style={{ textAlign: 'center' }}>
          {`Good until ${whenOf(state.until)}.`}
        </T>
      ) : null}
      <Button label="End it here" kind="quiet" onPress={onEnd} />
      {state.k === 'approved' ? (
        <SlideToConfirm key={turn} label={`Slide to pay ${howMany(people)}`} onDone={() => void pay()} />
      ) : state.k === 'waiting' ? (
        <View style={stack ? { gap: 10 } : { flexDirection: 'row', gap: 10 }}>
          <PasteButton
            look="button"
            flex={!stack}
            label="Paste answer"
            onText={(t) =>
              void act(async () => {
                const got = await api.takeAnswer(t);
                return got.ok ? null : got.message;
              })
            }
          />
          <Button label="Send the link" flex={!stack} onPress={() => link && void Share.share({ message: link }).catch(() => {})} />
        </View>
      ) : state.k === 'unread' ? (
        <Button label="Check again" large onPress={api.recheck} />
      ) : (
        <Button label={state.why ? 'Ask again' : 'Ask for approval'} large busy={busy} onPress={() => void act(async () => (await api.askAgain(), null))} />
      )}
    </View>
  );
}

/** A payday: being paid, stopped partway, or over. */
export function PaydayPage({ payday: p, sealed, onDone, onClose }: { payday: Payroll; sealed?: boolean; /** Leaves a finished one. */ onDone: () => void; onClose: () => void }) {
  const api = usePayroll();
  const { readAt } = useMoney();
  const live = api.current?.id === p.id;
  const running = live && api.running;
  const over = finished(p.status);
  const [asking, setAsking] = useState<null | 'rest' | PayrollRow>(null);
  const [books, setBooks] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const [links, setLinks] = useState<Map<string, { url: string; state: SentLinkState }>>(new Map());

  const counted = over ? p.rows.filter((r) => r.state === 'paid') : p.rows.filter((r) => r.state !== 'left');
  const paid = p.rows.filter((r) => r.state === 'paid').length;
  const shown = p.rows.map((r) => ({ id: r.id, name: r.name, job: '', pay: valueOf(r.amountWei, p.decimals) }));
  // Amounts hidden on Home: every line the same, and the same share each.
  const mine = shares(sealed ? shown.map(() => ({ pay: 1 })) : shown);
  const most = Math.max(...shown.map((r) => r.pay), 0) || 1;
  const rowOf = (x: Payee) => p.rows.find((r) => r.id === x.id)!;

  // Their links: read once they are paid, and again when the balance is.
  const wanted = p.rows.filter((r) => r.state === 'paid' && !r.to).map((r) => r.id).join();
  const ask = useRef(api.link);
  const day = useRef(p);
  useEffect(() => {
    ask.current = api.link;
    day.current = p;
  });
  useEffect(() => {
    if (!wanted) return;
    let on = true;
    void (async () => {
      for (const id of wanted.split(',')) {
        const got = await ask.current(day.current.rows.find((r) => r.id === id)!, day.current).catch(() => null);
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
    if (r.unsure) return 'May have been paid. Ask them.';
    if (r.state === 'left') return r.doneWei ? `${dollars(valueOf(r.doneWei, p.decimals))} paid, then left out` : 'Not paid';
    if (running && api.now && api.now.stage !== 'cost' && (api.now.rows ?? [api.now.row]).includes(r.id)) return STAGE[api.now.stage];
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

  const left = p.rows.filter((r) => r.state === 'waiting' || r.state === 'paying').length;
  if (asking) {
    const one = asking !== 'rest';
    return (
      <FlatPage
        stepKey="pay-leave"
        title={one ? `Leave ${asking.name} out?` : 'End this payday?'}
        sub={one ? 'They won’t be paid this time. You can pay them on their own whenever you like.' : `${howMany(left)} won’t be paid. Whoever was paid stays paid.${p.gas?.status === 'paid' ? ' The network cost is already paid and doesn’t come back.' : ''}`}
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

  if (books) return <BooksPage payday={p} sealed={sealed} onBack={() => setBooks(false)} onClose={onDone} />;

  // Someone has to approve what is left of it, so the page is about that until they have.
  const held = live && !running && !over ? api.approval : null;
  const started = p.rows.some((r) => r.state === 'paying');
  const together = running ? (api.now?.rows?.length ?? 1) : 1;
  const costNow = running && api.now?.stage === 'cost';
  const title = held && !paid
    ? held.k === 'approved'
      ? `Approved by ${held.by}, ${howMany(counted.length)}`
      : held.k === 'waiting'
        ? `Waiting for ${api.approvers.now.length === 1 ? approverLabel(api.approvers.now[0]) : 'an approver'}, ${howMany(counted.length)}`
        : `Not approved yet, ${howMany(counted.length)}`
    : costNow
    ? 'Paying the network cost first'
    : running
    ? together > 1
      ? `Paying ${together === counted.length ? `all ${together}` : `${together} of ${counted.length}`} at once`
      : `Paying ${Math.min(paid + 1, counted.length)} of ${counted.length}`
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
        ) : held ? (
          <Approval state={held} why={p.why} people={left} onEnd={() => setAsking('rest')} />
        ) : (
          <View style={{ gap: 8 }}>
            <Problem text={api.problem ?? p.why ?? null} />
            <Button label="End it here" kind="quiet" onPress={() => setAsking('rest')} />
            <Button label="Carry on" large onPress={api.carryOn} />
          </View>
        )
      }>
      <PayList
        title={title}
        total={over ? valueOf(p.rows.reduce((s, r) => s + wentOut(r), 0n).toString(), p.decimals) : counted.reduce((s, r) => s + valueOf(r.amountWei, p.decimals), 0)}
        team={shown}
        sealed={sealed}
        others={chainShows(p.chainId, (x) => rowOf(x).tag || rowOf(x).to || rowOf(x).linkTo)}
        othersNote={p.gas ? COST_SHOWS : undefined}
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
      {held && started ? (
        <View style={{ marginTop: 10 }}>
          <Fact label="One payment had started" value="Check it" onPress={api.carryOn} />
        </View>
      ) : null}
      {!over && p.gas ? (
        <View style={{ marginTop: 10 }}>
          <Fact label="Network cost" value={`${dollars(valueOf(p.gas.amount, p.decimals))}${p.gas.status === 'paid' ? ', paid' : costNow ? ', paying now' : ' on top'}`} />
        </View>
      ) : null}
      {over ? (
        <View style={{ marginTop: 10 }}>
          <Fact label="From" value={`${p.symbol} on ${payNetwork(p.chainId) ?? 'another network'}`} />
          {p.gas?.status === 'paid' ? <Fact label="Network cost" value={dollars(valueOf(p.gas.amount, p.decimals))} /> : null}
          {p.fees ? <Fact label="Gloam’s fee" value={dollars(valueOf(p.fees, p.decimals))} /> : null}
          {live && api.calendar ? <Fact label="Next payday" value={dayWords(paydayState(api.calendar, api.today).payday, api.today)} /> : null}
          {p.rows.some((r) => wentOut(r) > 0n) ? <Fact label="For your books" value="Get the file" onPress={() => setBooks(true)} /> : null}
        </View>
      ) : null}
    </Tray>
  );
}
