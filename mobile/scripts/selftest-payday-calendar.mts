/**
 * When a team is paid (src/money/paydayCalendar.ts): the days are gloam.trade's
 * for every rhythm over years, a payday that is over ticks off its day once, a
 * skipped or moved calendar never owes what it shouldn't, and the reminders are
 * the next mornings and nothing else. No network.
 *
 * Run: npx tsx scripts/selftest-payday-calendar.mts
 */
import assert from 'node:assert/strict';
import Module, { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

// The web's file is read where it stands: its "@/" is the web's own folder, and what it needs beyond that is this project's.
const req = createRequire(import.meta.url);
const WEB = fileURLToPath(new URL('../../app/src/', import.meta.url));
type Resolve = (id: string, parent: { filename?: string } | undefined, ...rest: unknown[]) => string;
const mod = Module as unknown as { _resolveFilename: Resolve };
const plain = mod._resolveFilename;
mod._resolveFilename = (id, parent, ...rest) => {
  try {
    return plain.call(Module, id.startsWith('@/') && parent?.filename?.startsWith(WEB) ? WEB + id.slice(2) : id, parent, ...rest);
  } catch (e) {
    if (/^(viem|@noble|@gloamtrade)($|\/)/.test(id)) return req.resolve(id);
    throw e;
  }
};
globalThis.fetch = async () => {
  throw new Error('A selftest tried to use the network');
};

const C = await import('../src/money/paydayCalendar');
const { createPayrollBook } = await import('../src/money/payrollBook');
type Cadence = import('../src/money/paydayCalendar').Cadence;
type PaydayCalendar = import('../src/money/paydayCalendar').PaydayCalendar;
type Payroll = import('../src/money/payrollBook').Payroll;
type PayrollRow = import('../src/money/payrollBook').PayrollRow;
const web = await import('../../app/src/lib/payrollSchedule');

let count = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  count++;
  console.log(`ok ${name}`);
}
const cal = (cadence: Cadence, startsOn: string, more: Partial<PaydayCalendar> = {}): PaydayCalendar => ({ cadence, startsOn, remind: true, ...more });
const RHYTHMS: Cadence[] = [
  ...Array.from({ length: 31 }, (_, i): Cadence => ({ kind: 'monthly', day: i + 1 })),
  ...Array.from({ length: 7 }, (_, i): Cadence => ({ kind: 'weekly', weekday: i })),
  { kind: 'biweekly', from: '2026-12-25' },
  { kind: 'biweekly', from: '2027-03-28' },
];

await test("every rhythm falls on gloam.trade's days, from each day of three years", () => {
  let checked = 0;
  for (const c of RHYTHMS)
    for (let d = '2026-11-01', i = 0; i < 1100; d = C.addDays(d, 1), i++) {
      assert.equal(C.paydayOnOrAfter(c, d), web.paydayOnOrAfter(c, d), `${JSON.stringify(c)} from ${d}`);
      checked++;
    }
  assert.equal(checked, RHYTHMS.length * 1100);
});

await test('what is next, how late and how many are owed: the same as there, paid or not', () => {
  for (const c of RHYTHMS)
    for (const paidThrough of [undefined, '2026-11-20', '2026-12-31', '2027-02-28'])
      for (let today = '2026-12-01', i = 0; i < 120; today = C.addDays(today, 3), i++) {
        const mine = cal(c, '2026-11-15', paidThrough ? { paidThrough } : {});
        const s = C.paydayState(mine, today);
        const w = web.scheduleState({ ...mine, paused: false }, today);
        assert.deepEqual([s.payday, s.late, s.owed], [w.payday, w.late, w.owed], `${JSON.stringify(mine)} on ${today}`);
        assert.deepEqual(C.paydaysAhead(mine, 4), web.paydaysAhead(mine, 4));
      }
});

await test('leap years and short months: the 31st is the last day', () => {
  assert.deepEqual(C.paydaysAhead(cal({ kind: 'monthly', day: 31 }, '2028-01-31'), 4), ['2028-01-31', '2028-02-29', '2028-03-31', '2028-04-30']);
  assert.deepEqual(C.paydaysAhead(cal({ kind: 'monthly', day: 30 }, '2027-12-31'), 3), ['2028-01-30', '2028-02-29', '2028-03-30']);
});

const row = (state: PayrollRow['state'], more: Partial<PayrollRow> = {}): PayrollRow => ({ id: 'r', person: 'p', name: 'Ada', to: '@ada', amountWei: '5000000', state, runId: '0'.repeat(32), ...more });
const payday = (n: number, status: Payroll['status'], rows: PayrollRow[], covers?: string): Payroll => ({ v: 1, id: String(n).repeat(32), createdAt: 1, chainId: 8453, pool: '0x', asset: '0x', symbol: 'USDC', decimals: 6, rows, order: ['r'], status, ...(covers ? { covers } : {}) });
const book = () => {
  const held = new Map<string, string>();
  let key: Uint8Array | null = null;
  return createPayrollBook(
    '0xAbC',
    { get: async () => key, set: async (k: Uint8Array) => void (key = k), clear: async () => void (key = null) } as never,
    { get: async (k: string) => held.get(k) ?? null, set: async (k: string, v: string) => void held.set(k, v), remove: async (k: string) => void held.delete(k) } as never,
  );
};
const MONTHLY = cal({ kind: 'monthly', day: 25 }, '2026-11-01');

await test('a payday ticks off its own day, only once it is over, and only if someone was paid', async () => {
  const b = book();
  await b.saveCalendar(MONTHLY);
  const through = async () => (await b.read()).calendar!.paidThrough;
  await b.put(payday(1, 'running', [row('waiting')], '2026-11-25'));
  assert.equal(await through(), undefined);
  await b.put(payday(1, 'paused', [row('paying')], '2026-11-25'));
  assert.equal(await through(), undefined);
  await b.put(payday(1, 'done', [row('paid')], '2026-11-25'));
  assert.equal(await through(), '2026-11-25');
  assert.equal(C.paydayState((await b.read()).calendar!, '2026-12-27').payday, '2026-12-25');
  await b.put(payday(2, 'done', [row('paid')]));
  assert.equal(await through(), '2026-11-25', 'an extra one ticks nothing off');
  await b.put(payday(3, 'ended', [row('left')], '2026-12-25'));
  assert.equal(await through(), '2026-11-25', 'ended before anyone was paid: still owed');
  await b.put(payday(4, 'ended', [row('left', { doneWei: '1' })], '2026-12-25'));
  assert.equal(await through(), '2026-12-25', 'ended with something paid: over');
  await b.put(payday(1, 'done', [row('paid', { paidAt: 9 })], '2026-11-25'));
  assert.equal(await through(), '2026-12-25', 'an older one written again never moves it back');
  await b.saveTeam({ people: [] });
  assert.equal(await through(), '2026-12-25');
  await b.saveCalendar(null);
  assert.equal((await b.read()).calendar, null);
  await b.put(payday(5, 'done', [row('paid')], '2027-01-25'));
  assert.equal((await b.read()).calendar, null, 'with no calendar there is nothing to tick');
});

await test('moving to other days owes nothing from the old ones, nor waits for one that was skipped', () => {
  const late = C.moved(MONTHLY, { kind: 'monthly', day: 28 }, '2026-12-27');
  assert.deepEqual(C.paydayState(late, '2026-12-27'), { payday: '2026-12-28', late: -1, owed: 0 });
  const skipped = C.withPaid(C.withPaid(MONTHLY, '2026-12-25'), '2027-01-25');
  assert.equal(C.paydayState(C.moved(skipped, { kind: 'weekly', weekday: 5 }, '2026-12-27'), '2026-12-27').payday, '2027-01-01');
  const paidToday = C.withPaid(MONTHLY, '2026-12-25');
  assert.equal(C.paydayState(C.moved(paidToday, { kind: 'weekly', weekday: 5 }, '2026-12-25'), '2026-12-25').payday, '2027-01-01', "today's was paid already");
  assert.ok(C.sameDays({ kind: 'biweekly', from: '2026-12-25' }, { kind: 'biweekly', from: '2027-01-08' }));
  assert.ok(!C.sameDays({ kind: 'biweekly', from: '2026-12-25' }, { kind: 'biweekly', from: '2027-01-01' }));
});

await test('paying the team a little early counts for that payday; a month away it is an extra one', () => {
  const c = C.withPaid(MONTHLY, '2026-11-25');
  assert.ok(C.likelyFor(c, '2026-12-20') && C.likelyFor(c, '2026-12-25') && C.likelyFor(c, '2027-02-01'));
  assert.ok(!C.likelyFor(c, '2026-12-01'));
  assert.ok(!C.likelyFor(cal({ kind: 'weekly', weekday: 5 }, '2026-12-26'), '2026-12-28'));
});

await test('reminders: the next six mornings still ahead, none when off, paid or passed', () => {
  const at = (iso: string) => new Date(iso).getTime();
  const c = C.withPaid(MONTHLY, '2026-11-25');
  assert.deepEqual(C.reminders(c, at('2026-12-25T08:59:00')), ['2026-12-25', '2027-01-25', '2027-02-25', '2027-03-25', '2027-04-25', '2027-05-25']);
  assert.equal(C.reminders(c, at('2026-12-25T09:00:00'))[0], '2027-01-25');
  assert.equal(C.reminders(C.withPaid(c, '2026-12-25'), at('2026-12-20T12:00:00'))[0], '2027-01-25', 'paid early: no reminder for it');
  assert.equal(C.reminders(cal({ kind: 'weekly', weekday: 5 }, '2026-06-01'), at('2026-12-27T12:00:00')).length, 6, 'months missed, the next ones still ring');
  assert.deepEqual(C.reminders({ ...c, remind: false }, 0), []);
  assert.deepEqual(C.reminders(null, 0), []);
  assert.equal(C.toDate('2026-12-25', C.REMIND_HOUR).getHours(), 9);
});

await test('words', () => {
  const on = (today: string, c = C.withPaid(MONTHLY, '2026-11-25')) => [C.dueWords(c, today), C.dueShort(c, today)];
  assert.deepEqual(on('2026-12-10'), [null, null]);
  assert.deepEqual(on('2026-12-20'), ['Payday in 5 days', null]);
  assert.deepEqual(on('2026-12-24'), ['Payday is tomorrow', 'Payday tomorrow']);
  assert.deepEqual(on('2026-12-25'), ['Payday is today', 'Payday today']);
  assert.deepEqual(on('2026-12-26'), ['Payday was yesterday', 'Payday is due']);
  assert.deepEqual(on('2027-01-03'), ['Payday was Fri 25 December 2026', 'Payday is due']);
  assert.deepEqual(on('2027-01-25'), ['2 paydays to pay', 'Payday is due']);
  assert.deepEqual(RHYTHMS.slice(30).map(C.cadenceShort), ['Last day of the month', 'Every Sunday', 'Every Monday', 'Every Tuesday', 'Every Wednesday', 'Every Thursday', 'Every Friday', 'Every Saturday', 'Every other Friday', 'Every other Sunday']);
  for (let i = 1; i <= 31; i++) assert.equal(C.ordinal(i), web.ordinal(i));
});

console.log(`${count} passed`);
