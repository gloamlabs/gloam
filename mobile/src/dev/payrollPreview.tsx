/** Payroll with a made-up team and a payday that only pretends, for looking at the pages (app/dev-flows). Nothing here reaches a chain or the phone's storage. */
import { useRef, useState } from 'react';

import { PayrollPage } from '@/flows/PayrollPage';
import { MoneyPreview, useMoney } from '@/money/MoneyProvider';
import { headOf, NO_TEAM, type Payroll, type PayrollPerson, type PayrollRow, type Team } from '@/money/payrollBook';
import { PeoplePreview } from '@/people';
import { PayrollCtx, type PayrollApi } from '@/payroll';

export type PayrollLook = 'pay-empty' | 'pay-team' | 'pay-short' | 'pay-run' | 'pay-stop' | 'pay-over' | 'pay-gone';
export const PAYROLL_LOOKS: { key: PayrollLook; label: string }[] = [
  { key: 'pay-empty', label: 'Payroll, nobody yet' },
  { key: 'pay-team', label: 'Payroll, a team' },
  { key: 'pay-short', label: 'Payroll, not enough' },
  { key: 'pay-run', label: 'Payroll, being paid' },
  { key: 'pay-stop', label: 'Payroll, stopped' },
  { key: 'pay-over', label: 'Payroll, paid' },
  { key: 'pay-gone', label: 'Payroll, saved team lost' },
];

const KNOWN = ['@ada', '@ben'];
const PEOPLE: PayrollPerson[] = [
  { id: 'a', name: 'Yomi', to: '@yomi', amount: '1400', note: 'December' },
  { id: 'b', name: 'Robin', to: '@robin', amount: '1800' },
  { id: 'c', name: 'Kris', to: '', amount: '900' },
  { id: 'd', name: 'Romeo', to: 'gloamr3.sample', amount: '1100' },
];
const row = (x: PayrollPerson, state: PayrollRow['state']): PayrollRow => ({ id: x.id, person: x.id, name: x.name, to: x.to, amountWei: `${Math.round(Number(x.amount) * 1e6)}`, state, runId: '0'.repeat(32), ...(state === 'paid' ? { paidAt: Date.now() } : {}) });
const payday = (people: PayrollPerson[], states: PayrollRow['state'][], status: Payroll['status'], at = Date.now(), why?: string): Payroll => ({
  v: 1, id: '1'.repeat(32), createdAt: at, chainId: 8453, pool: '0x', asset: '0x', symbol: 'USDC', decimals: 6, rows: people.map((x, i) => row(x, states[i] ?? 'waiting')), order: people.map((x) => x.id), status, why,
});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function PayrollPreview({ look, onClose }: { look: PayrollLook; onClose: () => void }) {
  const money = useMoney();
  const [team, setTeam] = useState<Team>(look === 'pay-empty' ? NO_TEAM : { people: PEOPLE });
  const [current, setCurrent] = useState<Payroll | null>(() =>
    look === 'pay-run'
      ? payday(PEOPLE, ['paid', 'paying'], 'running')
      : look === 'pay-stop'
        ? payday(PEOPLE, ['paid', 'waiting'], 'paused', Date.now(), '@robin points to a different Gloam address than when you approved this. Check with Robin, or tap their name to leave them out.')
        : look === 'pay-over'
          ? payday(PEOPLE, ['paid', 'paid', 'paid', 'paid'], 'done')
          : null,
  );
  const [now, setNow] = useState<PayrollApi['now']>(look === 'pay-run' ? { row: 'b', stage: 'proof' } : null);
  const [running, setRunning] = useState(look === 'pay-run');
  const [stopping, setStopping] = useState(false);
  const [gone, setGone] = useState(look === 'pay-gone');
  const stop = useRef(false);
  const [old] = useState(() => payday(PEOPLE, ['paid', 'paid', 'paid', 'paid'], 'done', Date.now() - 9 * 24 * 60 * 60_000));
  const play = async (from: Payroll) => {
    let p: Payroll = { ...from, status: 'running', why: undefined };
    stop.current = false;
    setStopping(false);
    setRunning(true);
    setCurrent(p);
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
    saveTeam: async (t) => setTeam(t),
    startOver: async () => { setGone(false); setTeam(NO_TEAM); },
    cover: async () => (look === 'pay-short' ? { ok: false, short: 1240 } : { ok: true }),
    check: async (people) => { await wait(900); return new Map(people.map((x) => [x.id, x.to])); },
    start: async (people) => { await wait(400); void play(payday(people, [], 'running')); return ''; },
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
          <PayrollPage onClose={onClose} onAdd={() => {}} />
        </PeoplePreview>
      </PayrollCtx.Provider>
    </MoneyPreview>
  );
}
