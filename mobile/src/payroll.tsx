/**
 * Payroll for the whole app: the team, its paydays, and the one being paid.
 * It lives above the pages, so a payday goes on while the person looks at
 * something else, and only one can run. The rules are in money/payroll.
 */
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';

import type { BookPorts } from '@/money/accountBook';
import { MONEY_NETWORKS } from '@/money/config';
import { clientFor } from '@/money/deposit';
import { lookupName } from '@/money/names';
import { useMoney } from '@/money/MoneyProvider';
import { isoDay, reminders, type PaydayCalendar } from '@/money/paydayCalendar';
import { sentId } from '@/money/multiSend';
import { approvalOf, askApproval, draftPayroll, leaveOut, payOrder, payrollNotes, payrollRunning, resolvePeople, runPayroll, runShape, weiOf, type PayOrder, type PayrollStage } from '@/money/payroll';
import { approverKey, approverLabel, approversNext, approversNow, approverWallet, MAX_APPROVERS, parseApproverInput, readReply, requestLink, runSummary, type ApprovalPolicy, type Approver, type ContractCheck } from '@/money/payrollApproval';
import { finished, NO_TEAM, PayrollGone, type Payroll, type PayrollHead, type PayrollPerson, type PayrollRow, type Team } from '@/money/payrollBook';
import { sentLinkState, type SentLinkState } from '@/money/spend';
import { remindPaydays } from '@/notify';

/** Whether the balance covers everyone: null while there is nothing to ask. */
export type Cover = { ok: true } | { ok: false; short: number } | { ok: false; short: 0; name: string };

/** Where the unfinished payday stands with the person who approves it. */
export type ApprovalState =
  /** Not sent to anyone yet, or it has to be asked again. `why` in words. */
  | { k: 'ask'; why: string | null; back?: boolean }
  | { k: 'waiting'; since: number }
  | { k: 'approved'; by: string; until: number }
  /** Their answer is here and couldn't be checked just now. */
  | { k: 'unread'; why: string };

export type PayrollApi = {
  /** This account can pay a team from this phone. */
  on: boolean;
  loading: boolean;
  /** The saved team can't be opened on this phone any more. */
  gone: boolean;
  problem: string | null;
  team: Team;
  heads: PayrollHead[];
  /** The payday being paid, or the one that isn't finished. */
  current: Payroll | null;
  /** Who is being paid now, and how far that is. */
  now: { row: string; stage: PayrollStage } | null;
  running: boolean;
  /** It stops once the person being paid now is. */
  stopping: boolean;
  saveTeam: (team: Team) => Promise<void>;
  startOver: () => Promise<void>;
  cover: (people: PayrollPerson[], chainId: number, symbol: string) => Promise<Cover>;
  /** Where each person is paid, checked now. Throws in words, with their name. */
  check: (people: PayrollPerson[]) => Promise<Map<string, string>>;
  /** Writes the payday down and starts paying. Resolves once it is written. */
  start: (people: PayrollPerson[], tags: Map<string, string>, chainId: number, symbol: string, /** The day of the calendar it is for. */ covers?: string) => Promise<string>;
  carryOn: () => void;
  stop: () => void;
  /** Leaves one person out of the unfinished payday, or ends it for everyone left. */
  leave: (who: string | 'rest') => Promise<void>;
  /** Who approves a payday before it is paid. Nobody: the payer alone. */
  approvers: { now: Approver[]; next: Approver[]; changesAt: number | null };
  /** Adds someone by @name or wallet. Resolves to why not, or null. */
  addApprover: (typed: string) => Promise<string | null>;
  removeApprover: (a: Approver) => Promise<void>;
  /** Drops a change that waits. */
  keepApprovers: () => Promise<void>;
  /** The unfinished payday's approval. Null when nobody has to approve it, or while that is read. */
  approval: ApprovalState | null;
  /** The link to send the approver. With `each`, it shows every payment. */
  approvalLink: (each: boolean) => string | null;
  /** Asks again, from new: no earlier answer counts. */
  askAgain: () => Promise<void>;
  /** Looks at their answer again, after it couldn't be checked. */
  recheck: () => void;
  /** Takes the answer they sent back. */
  takeAnswer: (text: string) => Promise<{ ok: boolean; message: string }>;
  open: (id: string) => Promise<Payroll | null>;
  /** How the file for the books was set last time, and where a change is kept (money/payrollBooks). */
  books: string | null;
  saveBooks: (next: (raw: string | null) => string) => Promise<void>;
  /** When the team is paid, and what day it is now. */
  calendar: PaydayCalendar | null;
  today: string;
  saveCalendar: (calendar: PaydayCalendar | null) => Promise<void>;
  /** All of it that a copy carries (money/accountBook). Null while the account is still opening. */
  book: BookPorts['payroll'] | null;
  /** The claim link one person was paid with, and whether it was used. Null until it is known here. */
  link: (row: PayrollRow) => Promise<{ url: string; state: SentLinkState } | null>;
};

const no = () => Promise.reject(new Error('Your private balance is still opening.'));
const OFF: PayrollApi = {
  on: false, loading: false, gone: false, problem: null, team: NO_TEAM, heads: [], current: null, now: null, running: false, stopping: false,
  saveTeam: no, startOver: no, cover: no, check: no, start: no, carryOn: () => {}, stop: () => {}, leave: no, open: async () => null, link: async () => null,
  approvers: { now: [], next: [], changesAt: null }, addApprover: no, removeApprover: no, keepApprovers: no, approval: null, approvalLink: () => null, askAgain: no, recheck: () => {}, takeAnswer: no, books: null, saveBooks: no, calendar: null, today: '2026-01-01', saveCalendar: no, book: null,
};
export const PayrollCtx = createContext<PayrollApi>(OFF);
export const usePayroll = () => useContext(PayrollCtx);

type Loaded = { account: string; team: Team; heads: PayrollHead[]; policy: ApprovalPolicy | null; books: string | null; calendar: PaydayCalendar | null; current: Payroll | null; problem: string | null; gone: boolean };
const AWAKE = 'gloam-payday';
/** A smart wallet's signature (a Safe, say), checked on the payday's own network. */
const contractCheck: ContractCheck = async ({ typed, text, signature, signer, chainId }) => {
  const net = MONEY_NETWORKS.find((n) => n.chainId === chainId);
  if (!net) return false;
  const c = clientFor(net);
  return (await c.verifyTypedData({ address: signer, ...typed, signature }).catch(() => false)) || c.verifyMessage({ address: signer, message: text, signature }).catch(() => false);
};
const say = (e: unknown) => (e instanceof Error && e.message ? e.message : 'Something went wrong.');

export function PayrollProvider({ children }: { children: ReactNode }) {
  const { payroll: port } = useMoney();
  const account = port?.account ?? null;
  const [kept, setKept] = useState<Loaded | null>(null);
  const [now, setNow] = useState<PayrollApi['now']>(null);
  /** The account whose payday is being paid. */
  const [busy, setBusy] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const wantStop = useRef(false);
  const going = useRef(false);
  // The newest port, for work that outlives a render: its stores and keys are read through it each time.
  const latest = useRef(port);
  useEffect(() => {
    latest.current = port;
  });
  const patch = useCallback((who: string, f: (k: Loaded) => Loaded) => setKept((k) => (k && k.account === who ? f(k) : k)), []);

  const run = useCallback(
    async (id: string) => {
      const at = latest.current;
      if (!at || going.current) return;
      going.current = true;
      wantStop.current = false;
      setStopping(false);
      setBusy(at.account);
      // The phone going to sleep would only pause it, but nobody wants to find it half done.
      await activateKeepAwakeAsync(AWAKE).catch(() => undefined);
      try {
        // A quiet pass over an older payday may still be sending a message: it ends by itself.
        for (let i = 0; i < 120 && payrollRunning(at.account); i++) await new Promise((r) => setTimeout(r, 500));
        const out = await runPayroll(id, {
          ...at.deps,
          contractCheck,
          book: at.book,
          runs: at.runs,
          notes: () => at.notes(),
          shouldStop: () => wantStop.current,
          onChange: (p, n) => {
            patch(at.account, (k) => ({ ...k, current: p }));
            setNow(n);
          },
        });
        patch(at.account, (k) => ({ ...k, current: out }));
      } catch (e) {
        const why = say(e);
        patch(at.account, (k) => ({ ...k, problem: why }));
      } finally {
        going.current = false;
        setBusy(null);
        setNow(null);
        setStopping(false);
        void deactivateKeepAwake(AWAKE).catch(() => undefined);
        const f = await at.book.read().catch(() => null);
        if (f) patch(at.account, (k) => ({ ...k, ...f }));
        latest.current?.refresh();
      }
    },
    [patch],
  );

  // Read once per account. A payday the app was closed in the middle of is shown as it stands, and waits for the person.
  useEffect(() => {
    if (!account) return;
    const at = latest.current;
    if (!at) return;
    let live = true;
    (async () => {
      const current = await at.book.current();
      const f = await at.book.read();
      const { heads } = f;
      if (!live) return;
      setKept({ account, ...f, current, problem: null, gone: false });
      // Someone paid whose message didn't get through: sent now, quietly. It moves no money.
      const owed = (await at.runs.list()).find((r) => r.payroll && !r.settled && !r.cancelled && heads.some((h) => h.id === r.payroll!.id && finished(h.status)));
      if (live && owed?.payroll && !going.current) await runPayroll(owed.payroll.id, { ...at.deps, book: at.book, runs: at.runs, notes: () => at.notes() }).catch(() => undefined);
    })().catch((e: unknown) => {
      if (live) setKept({ account, team: NO_TEAM, heads: [], policy: null, books: null, calendar: null, current: null, problem: say(e), gone: e instanceof PayrollGone });
    });
    return () => {
      live = false;
    };
  }, [account]);

  // What the approver's word is worth right now: read again when the payday, the rule or the hour changes.
  const [clock, setClock] = useState(() => Date.now());
  const unpaid = kept?.account === account && kept.current && !finished(kept.current.status) ? kept.current : null;
  const policy = kept?.account === account ? kept.policy : null;
  const calendar = kept?.account === account ? kept.calendar : null;
  const dated = Boolean(policy || calendar);
  useEffect(() => {
    if (!dated) return;
    const id = setInterval(() => setClock(Date.now()), 60_000);
    // Opened again after a night away: the day may be another one.
    const back = AppState.addEventListener('change', (s) => s === 'active' && setClock(Date.now()));
    return () => {
      clearInterval(id);
      back.remove();
    };
  }, [dated]);
  const today = isoDay(clock);
  // The phone's reminders are what the calendar says, put right whenever it is read or the day turns.
  // A team that couldn't be read says nothing about them, so they stay.
  const known = Boolean(kept && kept.account === account && (calendar || !kept.problem));
  const someone = Boolean(kept?.team.people.length);
  useEffect(() => {
    if (known) void remindPaydays(reminders(someone ? calendar : null, Date.now()));
  }, [known, someone, calendar, today]);
  const [judged, setJudged] = useState<{ of: Payroll; policy: ApprovalPolicy | null; state: ApprovalState | null } | null>(null);
  useEffect(() => {
    if (!unpaid || !account) return;
    let live = true;
    void approvalOf(unpaid, account, policy, { contractCheck }).then((got) => {
      if (!live) return;
      const state: ApprovalState | null = !got
        ? null
        : got.ok
          ? { k: 'approved', by: approverLabel(got.approver), until: got.reply.expiresAt * 1000 }
          : got.code === 'missing'
            ? unpaid.approval
              ? { k: 'waiting', since: unpaid.approval.askedAt }
              : { k: 'ask', why: null }
            : got.code === 'name_failed'
              ? { k: 'unread', why: got.message }
              : { k: 'ask', why: got.message, back: got.code === 'rejected' };
      setJudged({ of: unpaid, policy, state });
    });
    return () => {
      live = false;
    };
  }, [unpaid, policy, account, clock]);
  const approval = judged && judged.of === unpaid && judged.policy === policy ? judged.state : null;

  const value = useMemo<PayrollApi>(() => {
    if (!port || !account) return OFF;
    const mine = kept?.account === account ? kept : null;
    const running = busy === account;
    const again = async () => {
      const f = await port.book.read();
      patch(account, (k) => ({ ...k, ...f, problem: null, gone: false }));
    };
    const rule = mine?.policy ?? null;
    const inForce = approversNow(rule, clock);
    /** The payday that isn't finished, as it is written down now. */
    const unfinishedNow = async () => {
      if (running || going.current) throw new Error('This payday is running. Stop it first.');
      const p = await port.book.current();
      if (!p || finished(p.status)) throw new Error('That payday is over.');
      return p;
    };
    const keep = async (p: Payroll) => {
      await port.book.put(p);
      patch(account, (k) => ({ ...k, current: p }));
    };
    return {
      on: true,
      loading: !mine,
      gone: mine?.gone ?? false,
      problem: mine?.problem ?? null,
      team: mine?.team ?? NO_TEAM,
      heads: mine?.heads ?? [],
      current: mine?.current ?? null,
      now: running ? now : null,
      running,
      stopping,
      saveTeam: async (team) => {
        await port.book.saveTeam(team);
        await again();
      },
      startOver: async () => {
        await port.book.startOver();
        await again();
      },
      cover: async (people, chainId, symbol) => {
        const { net, token } = port.find(chainId, symbol);
        const rows = people.map((x) => ({ id: x.id, amountWei: weiOf(x.amount, token.decimals) ?? 0n, link: !x.to.trim() })).filter((r) => r.amountWei > 0n);
        const got: PayOrder = payOrder(rows, payrollNotes(await port.notes(), net, token), token.address);
        if (got.ok) return { ok: true };
        return 'row' in got ? { ok: false, short: 0, name: people.find((x) => x.id === got.row)?.name ?? 'someone' } : { ok: false, short: Number(got.shortWei) / 10 ** token.decimals };
      },
      check: (people) => resolvePeople(people),
      start: async (people, tags, chainId, symbol, covers) => {
        if (going.current) throw new Error('A payday is already running.');
        const last = await port.book.current();
        if (last && !finished(last.status)) throw new Error('The last payday isn’t finished. Carry on with it, or end it first.');
        const { net, token } = port.find(chainId, symbol);
        const drawn = draftPayroll({ people, tags, net, token, notes: await port.notes(), covers });
        // Someone has to approve it: written down and waiting, with nothing of it made.
        const asks = approversNow((await port.book.read()).policy, Date.now()).length > 0;
        const p = asks ? askApproval(drawn) : drawn;
        await port.book.put(p);
        patch(account, (k) => ({ ...k, current: p, problem: null }));
        if (!asks) void run(p.id);
        return p.id;
      },
      carryOn: () => {
        if (mine?.current) void run(mine.current.id);
      },
      stop: () => {
        wantStop.current = true;
        setStopping(true);
      },
      leave: async (who) => {
        if (!mine?.current) return;
        const out = await leaveOut(mine.current.id, who, { ...port.deps, book: port.book, runs: port.runs });
        const f = await port.book.read();
        patch(account, (k) => ({ ...k, ...f, current: out }));
        port.refresh();
      },
      open: (id) => port.book.get(id),
      calendar: mine?.calendar ?? null,
      today,
      saveCalendar: async (next) => {
        await port.book.saveCalendar(next);
        await again();
      },
      book: mine ? { read: () => port.book.kept(), put: (f) => port.book.takeIn(f).then(again) } : null,
      books: mine?.books ?? null,
      saveBooks: async (next) => {
        await port.book.saveBooks(next);
        const f = await port.book.read();
        patch(account, (k) => ({ ...k, books: f.books }));
      },
      approvers: { now: inForce, next: approversNext(rule, clock), changesAt: rule?.pending && clock < rule.pending.at ? rule.pending.at : null },
      addApprover: async (typed) => {
        const got = parseApproverInput(typed);
        if ('error' in got) return got.error;
        let a: Approver;
        if (got.kind === 'name') {
          const r = await lookupName(got.name);
          if (r === 'failed') return `Couldn't read @${got.name}. Try again in a moment.`;
          if (!r) return `Nobody holds @${got.name}.`;
          a = { kind: 'name', name: got.name, holder: r.holder as `0x${string}` };
        } else a = got;
        const wallet = approverWallet(a).toLowerCase();
        if (wallet === account) return 'That is you. It has to be someone else.';
        let why: string | null = null;
        await port.book.saveApprovers((was) => {
          const list = approversNext(was, Date.now());
          why = list.some((x) => approverWallet(x).toLowerCase() === wallet) ? `${approverLabel(a)} is already on the list.` : list.length >= MAX_APPROVERS ? `Up to ${MAX_APPROVERS} people can approve.` : null;
          return why ? null : [...list, a];
        });
        await again();
        return why;
      },
      removeApprover: async (a) => {
        await port.book.saveApprovers((was) => approversNext(was, Date.now()).filter((x) => approverKey(x) !== approverKey(a)));
        await again();
      },
      keepApprovers: async () => {
        await port.book.saveApprovers((was) => approversNow(was, Date.now()));
        await again();
      },
      approval: inForce.length ? approval : null,
      approvalLink: (each) => {
        const p = mine?.current;
        if (!p?.approval) return null;
        const shape = runShape(p, account);
        return requestLink({ v: 1, run: runSummary(shape, p.approval.salt), ...(each ? { lines: [...shape.rows], salt: p.approval.salt } : {}) });
      },
      recheck: () => setClock(Date.now()),
      askAgain: async () => keep(askApproval(await unfinishedNow())),
      takeAnswer: async (text) => {
        const reply = readReply(text);
        if (!reply) return { ok: false, message: 'That isn’t an answer to an approval. Copy the whole link they sent.' };
        const p = await unfinishedNow().catch(() => null);
        if (!p?.approval || p.id !== reply.run.id) return { ok: false, message: 'That answer is for a payday that isn’t waiting on this phone.' };
        const next: Payroll = { ...p, why: undefined, approval: { ...p.approval, reply } };
        const got = await approvalOf(next, account, (await port.book.read()).policy, { contractCheck });
        if (got && !got.ok && got.code === 'changed') return { ok: false, message: 'That answer is for an earlier request. Send them the new link.' };
        if (got && !got.ok && got.code !== 'rejected') return { ok: false, message: got.message };
        await keep(next);
        return got && !got.ok ? { ok: false, message: got.message } : { ok: true, message: got ? `Approved by ${approverLabel(got.approver)}.` : 'Approved.' };
      },
      link: async (row) => {
        const note = (await port.notes()).find((n) => n.id === sentId(row.runId, 0) && n.link);
        const got = note ? await sentLinkState(note) : null;
        return got ? { url: got.url, state: got.state } : null;
      },
    };
  }, [port, account, kept, busy, now, stopping, patch, run, clock, today, approval]);

  return <PayrollCtx.Provider value={value}>{children}</PayrollCtx.Provider>;
}

/** The networks and coins a team can be paid from: dollars only. */
export const payFrom = (chainId: number, symbol: string) => MONEY_NETWORKS.some((n) => n.chainId === chainId && n.stables.some((t) => t.symbol === symbol));
