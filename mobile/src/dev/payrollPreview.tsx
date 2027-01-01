/** Payroll with a made-up team and a payday that only pretends, for looking at the pages (app/dev-flows). Nothing here reaches a chain or the phone's storage. */
import { useRef, useState } from 'react';

import { PaydayDays } from '@/flows/PaydayDays';
import { PayrollPage } from '@/flows/PayrollPage';
import { MoneyPreview, useMoney } from '@/money/MoneyProvider';
import type { Approver } from '@/money/payrollApproval';
import { addDays, isoDay, withPaid, type PaydayCalendar } from '@/money/paydayCalendar';
import { headOf, NO_TEAM, type Payroll, type PayrollPerson, type PayrollRow, type Team } from '@/money/payrollBook';
import { PeoplePreview } from '@/people';
import { SOLANA_ID, STARKNET_ID } from '@/money/chains/assets';
import { placeAt } from '@/money/payroll';
import { misfit } from '@/money/payrollChain';
import { PayrollCtx, type ApprovalState, type PayrollApi } from '@/payroll';

export type PayrollLook = 'pay-ask' | 'pay-yes' | 'pay-no' | 'pay-empty' | 'pay-team' | 'pay-short' | 'pay-run' | 'pay-stop' | 'pay-over' | 'pay-gone' | 'pay-due' | 'pay-late' | 'pay-when' | 'pay-sol' | 'pay-sol-mix' | 'pay-sol-run' | 'pay-sol-over' | 'pay-stark' | 'pay-stark-links' | 'pay-stark-run' | 'pay-stark-over';
export const PAYROLL_LOOKS: { key: PayrollLook; label: string }[] = [
  { key: 'pay-empty', label: 'Payroll, nobody yet' },
  { key: 'pay-team', label: 'Payroll, a team' },
  { key: 'pay-due', label: 'Payroll, payday is today' },
  { key: 'pay-late', label: 'Payroll, paydays missed' },
  { key: 'pay-when', label: 'Payroll, which day' },
  { key: 'pay-short', label: 'Payroll, not enough' },
  { key: 'pay-run', label: 'Payroll, being paid' },
  { key: 'pay-stop', label: 'Payroll, stopped' },
  { key: 'pay-over', label: 'Payroll, paid' },
  { key: 'pay-gone', label: 'Payroll, saved team lost' },
  { key: 'pay-ask', label: 'Payroll, waiting for a yes' },
  { key: 'pay-yes', label: 'Payroll, approved' },
  { key: 'pay-no', label: 'Payroll, sent back' },
  { key: 'pay-sol', label: 'Payroll from Solana' },
  { key: 'pay-sol-mix', label: 'Payroll from Solana, someone who can’t be paid there' },
  { key: 'pay-sol-run', label: 'Payroll from Solana, being paid' },
  { key: 'pay-sol-over', label: 'Payroll from Solana, paid' },
  { key: 'pay-stark', label: 'Payroll from Starknet' },
  { key: 'pay-stark-links', label: 'Payroll from Starknet, opening a link' },
  { key: 'pay-stark-run', label: 'Payroll from Starknet, being paid' },
  { key: 'pay-stark-over', label: 'Payroll from Starknet, paid' },
];

const KNOWN = ['@ada', '@ben'];
const ADA: Approver = { kind: 'name', name: 'ada', holder: '0x00000000000000000000000000000000000000Ad' };
const PEOPLE: PayrollPerson[] = [
  { id: 'a', name: 'Yomi', to: '@yomi', amount: '1400', note: 'December' },
  { id: 'b', name: 'Robin', to: '@robin', amount: '1800' },
  { id: 'c', name: 'Kris', to: '', amount: '900' },
  { id: 'd', name: 'Romeo', to: 'gloamr3.sample', amount: '1100' },
];
/** The same people, paid on Solana or Starknet. */
const at = (to: string[]): PayrollPerson[] => PEOPLE.map(({ note: _, ...x }, i) => ({ ...x, to: to[i] }));
const THERE = at(['7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM', '', '4Nd1mBQtrMJVYVfKf2PJy9NZUZdTAsp7D4xWLs4gDB4T']);
const STARK = at(['0x04718f5a0fc34cc1af16a1cdee98ffb20c31f5cd61d6ab07201858f4287c938d', '0x068f5c6a61780768455de69077e07e89787839bf8166decfbf92b645209c0fb8', '', '0x01176a1bd84444c89232ec27754698e5d2e7e1a7f1539f12027f28b23ec9f3d8']);
const row = (x: PayrollPerson, state: PayrollRow['state']): PayrollRow => ({ id: x.id, person: x.id, name: x.name, to: x.to, amountWei: `${Math.round(Number(x.amount) * 1e6)}`, state, runId: '0'.repeat(32), ...(state === 'paid' ? { paidAt: Date.now() } : {}) });
const payday = (people: PayrollPerson[], states: PayrollRow['state'][], status: Payroll['status'], at = Date.now(), why?: string): Payroll => ({
  v: 1, id: '1'.repeat(32), createdAt: at, chainId: 8453, pool: '0x', asset: '0x', symbol: 'USDC', decimals: 6, rows: people.map((x, i) => row(x, states[i] ?? 'waiting')), order: people.map((x) => x.id), status, why, gas: { amount: '950000', status: states.length ? 'paid' : 'due' },
});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

const thereOver = (states: PayrollRow['state'][], status: Payroll['status'], stark = false): Payroll => ({ ...payday(stark ? STARK : THERE, states, status), chainId: stark ? STARKNET_ID : SOLANA_ID, pool: '', asset: 'usdc', gas: undefined, ...(stark && status === 'done' ? { fees: '1000000' } : {}) });

export function PayrollPreview({ look, onClose }: { look: PayrollLook; onClose: () => void }) {
  const money = useMoney();
  const [team, setTeam] = useState<Team>(look === 'pay-empty' ? NO_TEAM : look === 'pay-sol-mix' ? { people: PEOPLE, chainId: SOLANA_ID, symbol: 'USDC' } : look.startsWith('pay-sol') ? { people: THERE, chainId: SOLANA_ID, symbol: 'USDC' } : look.startsWith('pay-stark') ? { people: STARK, chainId: STARKNET_ID, symbol: 'USDC' } : { people: PEOPLE });
  const [current, setCurrent] = useState<Payroll | null>(() =>
    look === 'pay-run'
      ? payday(PEOPLE, ['paid', 'paying'], 'running')
      : look === 'pay-stop'
        ? payday(PEOPLE, ['paid', 'waiting'], 'paused', Date.now(), '@robin points to a different Gloam address than when you approved this. Check with Robin, or tap their name to leave them out.')
        : look === 'pay-sol-run'
          ? thereOver(['paying', 'paying', 'waiting', 'paying'], 'running')
        : look === 'pay-sol-over' || look === 'pay-stark-over'
          ? thereOver(['paid', 'paid', 'paid', 'paid'], 'done', look === 'pay-stark-over')
        : look === 'pay-stark-run'
          ? thereOver(['paying', 'paying', 'waiting', 'paying'], 'running', true)
        : look === 'pay-stark-links'
          ? thereOver(['paid', 'paid', 'waiting', 'paid'], 'running', true)
        : look === 'pay-over'
          ? payday(PEOPLE, ['paid', 'paid', 'paid', 'paid'], 'done')
          : look === 'pay-ask' || look === 'pay-yes' || look === 'pay-no'
            ? payday(PEOPLE, [], 'paused')
            : null,
  );
  const [approvers, setApprovers] = useState<Approver[]>(look === 'pay-ask' || look === 'pay-yes' || look === 'pay-no' ? [ADA] : []);
  const [approval, setApproval] = useState<ApprovalState | null>(() =>
    look === 'pay-ask' ? { k: 'waiting', since: Date.now() } : look === 'pay-yes' ? { k: 'approved', by: '@ada', until: Date.now() + 3 * 24 * 60 * 60_000 } : look === 'pay-no' ? { k: 'ask', why: 'Sent back by @ada: Robin’s pay looks too high', back: true } : null,
  );
  const [now, setNow] = useState<PayrollApi['now']>(look === 'pay-run' ? { row: 'b', stage: 'proof' } : look === 'pay-sol-run' || look === 'pay-stark-run' ? { row: 'a', rows: ['a', 'b', 'd'], stage: 'sending' } : look === 'pay-stark-links' ? { row: 'c', rows: ['c'], stage: 'link' } : null);
  const [running, setRunning] = useState(look === 'pay-run' || look === 'pay-sol-run' || look === 'pay-stark-run' || look === 'pay-stark-links');
  const [stopping, setStopping] = useState(false);
  const [gone, setGone] = useState(look === 'pay-gone');
  const stop = useRef(false);
  const [books, setBooks] = useState<string | null>(null);
  const [at] = useState(() => Date.now());
  const [calendar, setCalendar] = useState<PaydayCalendar | null>(() => (look === 'pay-due' || look === 'pay-when' ? { cadence: { kind: 'monthly', day: Number(isoDay(Date.now()).slice(8)) }, startsOn: isoDay(Date.now()), remind: true } : look === 'pay-late' ? { cadence: { kind: 'weekly', weekday: 5 }, startsOn: addDays(isoDay(Date.now()), -9), remind: false } : look === 'pay-over' ? { cadence: { kind: 'monthly', day: Number(isoDay(Date.now()).slice(8)) }, startsOn: isoDay(Date.now()), paidThrough: isoDay(Date.now()), remind: true } : null));
  const [old] = useState(() => payday(PEOPLE, ['paid', 'paid', 'paid', 'paid'], 'done', Date.now() - 9 * 24 * 60 * 60_000));
  const play = async (from: Payroll) => {
    let p: Payroll = { ...from, status: 'running', why: undefined };
    stop.current = false;
    setStopping(false);
    setRunning(true);
    setCurrent(p);
    if (p.gas?.status === 'due') {
      setNow({ row: p.rows[0].id, stage: 'cost' });
      await wait(1600);
      p = { ...p, gas: { ...p.gas, status: 'paid' } };
      setCurrent(p);
    }
    for (const r of p.rows) {
      if (r.state === 'paid' || r.state === 'left') continue;
      if (stop.current) break;
      for (const stage of ['proof', 'sending'] as const) {
        setNow({ row: r.id, stage });
        await wait(1300);
      }
      p = { ...p, rows: p.rows.map((x) => (x.id === r.id ? { ...x, state: 'paid', paidAt: Date.now() } : x)) };
      setCurrent(p);
    }
    setNow(null);
    setRunning(false);
    setCurrent({ ...p, status: p.rows.every((r) => r.state === 'paid' || r.state === 'left') ? 'done' : 'paused' });
  };
  const api: PayrollApi = {
    on: true, loading: false, gone, problem: null, team, heads: look === 'pay-empty' ? [] : [headOf(old)], current, now, running, stopping,
    pots: look.startsWith('pay-sol') ? [{ chainId: SOLANA_ID, symbol: 'USDC', network: 'Solana', usd: 7400 }] : look.startsWith('pay-stark') ? [{ chainId: STARKNET_ID, symbol: 'USDC', network: 'Starknet', usd: 6900 }] : [],
    saveTeam: async (t) => setTeam(t),
    startOver: async () => { setGone(false); setTeam(NO_TEAM); },
    books,
    book: null,
    calendar,
    today: isoDay(at),
    saveCalendar: async (next) => setCalendar(next),
    saveBooks: async (next) => setBooks(next),
    cover: async (people, chainId) => {
      const why = misfit(people, placeAt(chainId));
      return why ? { ok: false, short: 0, why } : look === 'pay-short' ? { ok: false, short: 1240 } : { ok: true };
    },
    check: async (people, chainId) => { await wait(900); return { tags: new Map(people.map((x) => [x.id, x.to])), ...(placeAt(chainId) ? {} : { cost: { wei: '950000', decimals: 6 } }), ...(chainId === STARKNET_ID ? { first: ['b'], fee: { one: '250000', all: 1 } } : {}) }; },
    start: async (people, _tags, chain, _symbol, covers) => {
      if (covers) setCalendar((c) => c && withPaid(c, covers));
      await wait(400);
      if (approvers.length) {
        setApproval({ k: 'waiting', since: Date.now() });
        setCurrent(payday(people, [], 'paused'));
      } else void play({ ...payday(people, [], 'running'), chainId: chain, ...(placeAt(chain) ? { gas: undefined } : {}) });
      return '';
    },
    approvers: { now: approvers, next: approvers, changesAt: null },
    addApprover: async (typed) => { await wait(500); if (!/^(@|0x)/.test(typed)) return 'Enter their @name or a wallet address (0x…).'; setApprovers((a) => [...a, { kind: 'name', name: typed.replace('@', ''), holder: '0x00000000000000000000000000000000000000Bb' }]); return null; },
    removeApprover: async (a) => setApprovers((all) => all.filter((x) => x !== a)),
    keepApprovers: async () => {},
    approval: approvers.length ? approval : null,
    approvalLink: (each) => `https://www.gloam.trade/app/payroll/approve#r=${'sample'.repeat(each ? 900 : 60)}`,
    askAgain: async () => { await wait(300); setApproval({ k: 'waiting', since: Date.now() }); },
    recheck: () => {},
    takeAnswer: async () => { await wait(300); setApproval({ k: 'approved', by: '@ada', until: Date.now() + 3 * 24 * 60 * 60_000 }); return { ok: true, message: '' }; },
    carryOn: () => { if (current) void play(current); },
    stop: () => { stop.current = true; setStopping(true); },
    leave: async (who) => {
      await wait(400);
      setCurrent((c) => {
        if (!c) return c;
        const rows = c.rows.map((r): PayrollRow => ((who === 'rest' || r.id === who) && r.state !== 'paid' ? { ...r, state: 'left' } : r));
        return { ...c, rows, why: undefined, status: who === 'rest' ? 'ended' : rows.every((r) => r.state === 'paid' || r.state === 'left') ? 'done' : 'paused' };
      });
    },
    open: async () => old,
    link: async () => ({ url: 'https://www.gloam.trade/c#gloam1.sample', state: 'open' }),
  };
  const holdings = [
    { symbol: 'USDC', network: 'Base', chainId: 8453, vault: 'new' as const, usd: 6200, notes: 3 },
    { symbol: 'USDG', network: 'Robinhood Chain', chainId: 4663, vault: 'new' as const, usd: 1180.12, notes: 1 },
  ];
  return (
    <MoneyPreview value={{ ...money, holdings } as never}>
      <PayrollCtx.Provider value={api}>
        <PeoplePreview list={[]} saved={KNOWN}>
          {look === 'pay-when' ? <PaydayDays onBack={onClose} onClose={onClose} /> : <PayrollPage onClose={onClose} onAdd={() => {}} />}
        </PeoplePreview>
      </PayrollCtx.Provider>
    </MoneyPreview>
  );
}
