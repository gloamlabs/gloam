/**
 * What an account has besides its money, on two phones (src/money/accountBook.ts),
 * with each phone's own stores (peopleStore, payrollBook) and a stand-in for
 * /api/recovery that keeps the server's rule: a save must be newer than what is
 * held, or 409, and only its own write token may save.
 *
 *  - a new phone has all of it after one round; the money backup is never touched
 *  - what was added, changed or removed on either phone ends up on both, and then nothing is written
 *  - a phone that lost its key, or was wiped, takes everything back and empties nothing
 *  - a payday that isn't over is never carried; a paid day never comes back as owed
 *  - an approver set on one phone holds on the other, and a second phone can't get round the wait
 *  - an older copy, another's copy and a copy from a later app change nothing
 *  - a full house still fits; a failed save loses nothing
 *
 * Run: npx tsx scripts/selftest-account-book.mts
 */
import './stub-images.mts';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import type { BackupServer } from '../src/money/backupWrite';
import type { Payroll, PayrollPerson } from '../src/money/payrollBook';
import type { RecoveryKeys } from '../src/money/recovery';

const { alike, bookKeys, fitted, mergePayroll, openBook, sealBook, syncBook } = await import('../src/money/accountBook');
const { sealBackup } = await import('../src/money/backupWrite');
const { keysFromSecret, openBackup } = await import('../src/money/recovery');
const { createPayrollBook, KEEP_PAYDAYS } = await import('../src/money/payrollBook');
const { peopleIn, withPaid, withPerson, withoutPerson, paidBefore } = await import('../src/money/peopleStore');
const { approversNow } = await import('../src/money/payrollApproval');

const OWNER = '0x00000000000000000000000000000000000000aa';
const newKeys = () => keysFromSecret(new Uint8Array(randomBytes(32)));
const hex = (n: number) => randomBytes(n).toString('hex');

function stand() {
  const held = new Map<string, { c: string; n: number; t: number; w: string }>();
  const s = {
    puts: 0,
    gets: 0,
    held,
    down: false,
    before: undefined as undefined | (() => Promise<void> | void),
    get: async (id: string) => {
      s.gets++;
      if (s.down) throw new Error('Backup service answered 503');
      const h = held.get(id);
      return h ? { c: h.c, n: h.n, t: h.t } : null;
    },
    put: async (b: { id: string; write: string; c: string; n: number }) => {
      const once = s.before;
      s.before = undefined;
      await once?.();
      if (s.down) return { status: 503 };
      assert.match(b.id, /^[0-9a-f]{64}$/);
      assert.match(b.write, /^[0-9a-f]{64}$/);
      assert.match(b.c, /^[A-Za-z0-9+/]+={0,2}$/);
      assert.ok(b.c.length <= 512_000, 'the server takes no more');
      const had = held.get(b.id);
      if (had && had.w !== b.write) return { status: 403 };
      if (had && b.n <= had.n) return { status: 409 };
      s.puts++;
      held.set(b.id, { c: b.c, n: b.n, t: 1, w: b.write });
      return { status: 200, data: { n: b.n, t: 1 } };
    },
  };
  return s satisfies BackupServer & Record<string, unknown>;
}

function phone(server: ReturnType<typeof stand>, keys: RecoveryKeys) {
  const chain = new Map<string, Uint8Array>();
  const disk = new Map<string, string>();
  const slot = (k: string) => ({ get: async () => chain.get(k) ?? null, set: async (v: Uint8Array) => void chain.set(k, v), clear: async () => void chain.delete(k) });
  const people = peopleIn((o) => slot(`people:${o}`));
  const payroll = createPayrollBook(OWNER, slot('payroll-key'), { get: async (k) => disk.get(k) ?? null, set: async (k, v) => void disk.set(k, v), remove: async (k) => void disk.delete(k) });
  const me = { name: null as string | null, face: null as string | null };
  const p = {
    chain,
    disk,
    people,
    payroll,
    me,
    signedIn: true,
    sync: () =>
      syncBook({
        keys,
        server,
        still: () => p.signedIn,
        memory: { get: async () => disk.get('book') ?? null, set: async (v) => void disk.set('book', v) },
        ports: {
          ...me,
          setName: (v) => void (me.name = v),
          setFace: (v) => void (me.face = v),
          people: { read: () => people.read(OWNER), put: (f) => people.put(OWNER, f) },
          payroll: { read: () => payroll.kept(), put: (f) => payroll.takeIn(f) },
        },
      }),
    saved: async () => (await people.change(OWNER, (b) => b)).saved,
    all: async () => {
      const f = await payroll.read();
      return { ...me, people: await people.change(OWNER, (b) => b), ...f };
    },
  };
  return p;
}
const person = (id: string, name: string, amount = '100', to = `@${name.toLowerCase()}`): PayrollPerson => ({ id, name, to, amount });
const payday = (id: string, at: number, status: Payroll['status'], people: PayrollPerson[], extra: Partial<Payroll> = {}): Payroll => ({
  v: 1, id, createdAt: at, chainId: 8453, pool: '0xpool', asset: '0xusdc', symbol: 'USDC', decimals: 6, order: people.map((x) => x.id), status,
  rows: people.map((x) => ({ id: x.id, person: x.id, name: x.name, to: x.to, tag: `gloamr1.${x.id.repeat(30)}`, amountWei: '100000000', state: status === 'done' ? 'paid' : 'waiting', runId: hex(16), ...(status === 'done' ? { paidAt: at } : {}) })), ...extra,
});
let passed = 0;
const ok = (what: string) => {
  passed++;
  console.log(`ok ${what}`);
};
const APPROVER = { kind: 'wallet', address: '0x00000000000000000000000000000000000000Bb' } as const;
const OTHER = { kind: 'wallet', address: '0x00000000000000000000000000000000000000Cc' } as const;

// 1. A new phone.
{
  const s = stand();
  const k = newKeys();
  const money = { v: 1 as const, savedAt: 1, notes: [] };
  s.held.set(k.id, { c: sealBackup(k, money), n: 7, t: 1, w: k.write });
  const a = phone(s, k);
  await a.sync();
  assert.equal(s.puts, 0, 'nothing yet, nothing filed');
  a.me.name = 'Duke';
  a.me.face = 'romeo';
  await a.people.change(OWNER, (b) => withPaid(withPerson(withPerson(b, '@yomi'), '@robin'), 'gloamr1.abc'));
  await a.payroll.saveTeam({ people: [person('p1', 'Yomi'), person('p2', 'Kris', '900', '')], chainId: 8453, symbol: 'USDC' });
  await a.payroll.saveCalendar({ cadence: { kind: 'monthly', day: 28 }, startsOn: '2026-12-01', remind: true });
  await a.payroll.saveBooks(() => '{"kind":"xero"}');
  await a.payroll.saveApprovers(() => [APPROVER]);
  const done = hex(16);
  await a.payroll.put(payday(done, 1000, 'done', [person('p1', 'Yomi')], { covers: '2026-12-28' }));
  await a.payroll.put(payday(hex(16), 2000, 'paused', [person('p1', 'Yomi')]));
  await a.sync();

  const b = phone(s, k);
  await b.sync();
  const [x, y] = [await a.all(), await b.all()];
  assert.deepEqual({ ...y, heads: 0 }, { ...x, heads: 0 });
  assert.deepEqual([y.name, y.face, y.people.saved, y.team.people.length], ['Duke', 'romeo', ['@robin', '@yomi'], 2]);
  assert.ok(paidBefore(y.people, 'gloamr1.abc'), 'an address paid from the old phone is known');
  assert.equal(y.calendar?.paidThrough, '2026-12-28', 'the day paid there is not owed here');
  assert.deepEqual(y.heads, x.heads.filter((h) => h.id === done), 'the finished payday, and not the one still going');
  const got = await b.payroll.get(done);
  assert.equal(got?.rows[0].amountWei, '100000000');
  assert.equal(await b.payroll.current(), null, 'nothing to carry on with on the second phone');
  assert.ok((await a.payroll.get(done))?.rows[0].tag, 'the first phone keeps what it had');
  assert.ok((await a.payroll.current())?.status === 'paused');
  const puts = s.puts;
  for (const p of [a, b, a, b]) await p.sync();
  assert.equal(s.puts, puts, 'settled: nothing more is written');
  assert.deepEqual([s.held.get(k.id)!.n, openBackup(k, s.held.get(k.id)!.c)], [7, money], 'the backup that holds the money was never written');
  assert.equal(s.held.size, 2);
  const own = bookKeys(k);
  assert.ok(![own.id, own.write].some((v) => v === k.id || v === k.write) && !alike([...own.key], [...k.key]));
  const text = Buffer.from(s.held.get(own.id)!.c, 'base64').toString('latin1');
  assert.ok(!/yomi|duke|kris/i.test(text), 'sealed');
  ok('a new phone has the name, face, people, team, payday, approver and finished paydays; the money backup is untouched');
}

// 2. Both phones change it.
{
  const s = stand();
  const k = newKeys();
  const [a, b] = [phone(s, k), phone(s, k)];
  await a.people.change(OWNER, (x) => withPerson(withPerson(withPerson(x, '@one'), '@two'), '@three'));
  await a.payroll.saveTeam({ people: [person('1', 'One'), person('2', 'Two'), person('3', 'Three')], chainId: 8453, symbol: 'USDC' });
  await a.payroll.saveCalendar({ cadence: { kind: 'weekly', weekday: 5 }, startsOn: '2026-12-01', remind: true });
  await a.sync();
  await b.sync();
  // Neither knows of the other's yet.
  await a.people.change(OWNER, (x) => withPerson(withoutPerson(x, '@one'), '@four'));
  await b.people.change(OWNER, (x) => withPerson(withoutPerson(x, '@TWO'), '@five'));
  const ta = (await a.payroll.read()).team;
  await a.payroll.saveTeam({ ...ta, people: [...ta.people.filter((x) => x.id !== '1'), person('4', 'Four')] });
  const tb = (await b.payroll.read()).team;
  await b.payroll.saveTeam({ people: [...tb.people.map((x) => (x.id === '2' ? { ...x, amount: '250' } : x)), person('5', 'Five')], chainId: 56, symbol: 'USDT' });
  await a.payroll.put(payday(hex(16), 1, 'done', [person('3', 'Three')], { covers: '2026-12-18' }));
  await b.payroll.put(payday(hex(16), 2, 'done', [person('3', 'Three')], { covers: '2026-12-04' }));
  a.me.name = 'Shop';
  await a.sync();
  await b.sync();
  await a.sync();
  const [x, y] = [await a.all(), await b.all()];
  assert.deepEqual({ ...x, heads: 0, people: 0 }, { ...y, heads: 0, people: 0 });
  assert.deepEqual(x.heads, y.heads);
  assert.deepEqual([...x.people.saved].sort(), ['@five', '@four', '@three']);
  assert.deepEqual([...y.people.saved].sort(), ['@five', '@four', '@three']);
  assert.deepEqual(x.team.people.map((q) => `${q.name} ${q.amount}`).sort(), ['Five 100', 'Four 100', 'Three 100', 'Two 250']);
  assert.deepEqual([x.team.chainId, x.team.symbol], [56, 'USDT'], 'the coin and its network go together');
  assert.equal(x.calendar?.paidThrough, '2026-12-18', 'the later payday stands');
  assert.equal(y.name, 'Shop');
  const puts = s.puts;
  for (const p of [b, a, b, a]) await p.sync();
  assert.equal(s.puts, puts);
  // Taken away on one: gone from the other, and it stays gone.
  await a.payroll.saveCalendar(null);
  await a.payroll.saveTeam({ ...x.team, people: x.team.people.filter((q) => q.id === '3') });
  await a.sync();
  await b.sync();
  await a.sync();
  assert.deepEqual([(await b.all()).calendar, (await b.all()).team.people.map((q) => q.id)], [null, ['3']]);
  assert.deepEqual((await a.all()).team.people.map((q) => q.id), ['3']);
  // Everyone taken out, on purpose, is an empty team on both.
  await b.payroll.saveTeam({ ...x.team, people: [] });
  await b.sync();
  await a.sync();
  assert.equal((await a.all()).team.people.length, 0);
  ok('added, changed and removed on either phone ends up on both, then nothing is written');
}

// 3. Another phone saves in the middle of a round, and a round that fails.
{
  const s = stand();
  const k = newKeys();
  const [a, b] = [phone(s, k), phone(s, k)];
  await a.people.change(OWNER, (x) => withPerson(x, '@a'));
  await b.people.change(OWNER, (x) => withPerson(x, '@b'));
  s.before = () => b.sync();
  await a.sync();
  await b.sync();
  assert.deepEqual([[...(await a.saved())].sort(), [...(await b.saved())].sort()], [['@a', '@b'], ['@a', '@b']]);
  s.down = true;
  await a.people.change(OWNER, (x) => withoutPerson(x, '@b'));
  await assert.rejects(a.sync());
  assert.deepEqual(await a.saved(), ['@a']);
  s.down = false;
  await a.sync();
  await b.sync();
  assert.deepEqual(await b.saved(), ['@a'], 'a removal made offline still goes through');
  // Saved there, and the app closed before it was noted here.
  const memory = a.disk.get('book')!;
  await a.people.change(OWNER, (x) => withPerson(x, '@c'));
  await a.sync();
  a.disk.set('book', memory);
  const puts = s.puts;
  await a.sync();
  assert.deepEqual([[...(await a.saved())].sort(), s.puts], [['@a', '@c'], puts]);
  ok('two rounds at once, no connection, and an app closed halfway lose nothing');
}

// 4. A phone restored without its keys, one wiped, and one whose copy went missing.
{
  const s = stand();
  const k = newKeys();
  const a = phone(s, k);
  a.me.name = 'Duke';
  await a.people.change(OWNER, (x) => withPerson(x, '@yomi'));
  await a.payroll.saveTeam({ people: [person('1', 'One')], chainId: 8453, symbol: 'USDC' });
  await a.payroll.put(payday(hex(16), 1, 'done', [person('1', 'One')]));
  await a.sync();
  const before = await a.all();
  a.chain.clear();
  await assert.rejects(a.payroll.read(), /can't open the team/);
  await a.sync();
  assert.deepEqual({ ...(await a.all()) }, before, 'restored without its keys: all back');
  a.disk.clear();
  await a.sync();
  assert.deepEqual(await a.all(), before, 'the app deleted and put back: all back');
  const puts = s.puts;
  await a.sync();
  assert.equal(s.puts, puts, 'and nothing emptied up there');
  s.held.clear();
  await a.sync();
  const b = phone(s, k);
  await b.sync();
  assert.deepEqual((await b.all()).team, before.team, 'gone from the server: put back up');
  // With nothing to take in, a list that can't be opened stays shut, for the person to decide.
  const c = phone(stand(), k);
  await c.payroll.saveTeam({ people: [person('1', 'One')] });
  c.chain.clear();
  await c.sync();
  await assert.rejects(c.payroll.read(), /can't open the team/);
  ok('a lost key or a wiped phone takes it all back, and never empties the copy');
}

// 5. Approvers.
{
  const s = stand();
  const k = newKeys();
  const [a, b] = [phone(s, k), phone(s, k)];
  const now = Date.now();
  await a.payroll.saveApprovers(() => [APPROVER], now);
  await a.sync();
  // A second phone that hasn't read it yet names somebody else, which on its own needs no wait.
  await b.payroll.saveApprovers(() => [OTHER], now);
  await b.sync();
  assert.deepEqual(approversNow((await b.payroll.read()).policy, now), [APPROVER], 'the rule on record stands');
  await b.payroll.saveApprovers(() => [], now);
  await b.sync();
  await a.sync();
  const rule = (await a.payroll.read()).policy;
  assert.deepEqual([approversNow(rule, now), approversNow(rule, now + 25 * 3_600_000)], [[APPROVER], []], 'taken off with the same wait on both');
  ok('approvers hold on every phone, with the same wait');
}

// 6. Copies that must change nothing.
{
  const s = stand();
  const k = newKeys();
  const a = phone(s, k);
  const at = bookKeys(k).id;
  await a.people.change(OWNER, (x) => withPerson(x, '@old'));
  await a.sync();
  const old = { ...s.held.get(at)! };
  await a.people.change(OWNER, (x) => withPerson(withoutPerson(x, '@old'), '@new'));
  await a.sync();
  s.held.set(at, old);
  await a.sync();
  assert.deepEqual(await a.saved(), ['@new'], 'an older copy brings nothing back');
  assert.deepEqual(openBook(bookKeys(k), s.held.get(at)!.c).people?.saved, ['@new'], 'and is put right');
  s.held.set(at, { ...old, n: 99 });
  await assert.rejects(a.sync(), /not the one it says/);
  assert.deepEqual(await a.saved(), ['@new'], 'nor passed off as a newer one');
  s.held.set(at, { ...old, n: 100, c: sealBook(bookKeys(newKeys()), { v: 1, n: 100, name: 'Mallory' }) });
  await assert.rejects(a.sync());
  s.held.set(at, { ...old, n: 101, c: sealBook(bookKeys(k), { v: 2, n: 101 } as never) });
  const puts = s.puts;
  await assert.rejects(a.sync(), /newer version/);
  assert.deepEqual([a.me.name, await a.saved(), s.puts], [null, ['@new'], puts]);
  // What a later app adds beside these is kept.
  s.held.set(at, { ...old, n: 102, c: sealBook(bookKeys(k), { v: 1, n: 102, people: { saved: ['@new'], paid: [] }, extra: 1, payroll: { later: 2 } } as never) });
  a.me.name = 'N';
  await a.sync();
  const kept = openBook(bookKeys(k), s.held.get(at)!.c) as unknown as { extra: number; name: string; payroll: { later: number } };
  assert.deepEqual([kept.extra, kept.name, kept.payroll.later], [1, 'N', 2]);
  ok('an older, false or foreign copy changes nothing; a later app’s additions stay');
}

// 7. A full house: 200 people with long addresses, three years of paydays.
{
  const s = stand();
  const k = newKeys();
  const a = phone(s, k);
  const team = Array.from({ length: 200 }, (_, i) => person(`p${i}`, `Person ${i}`, '1234.56', `gloamr2.${randomBytes(1250).toString('base64url')}`));
  await a.payroll.saveTeam({ people: team, chainId: 8453, symbol: 'USDC' });
  for (let i = 0; i < KEEP_PAYDAYS + 2; i++) await a.payroll.put(payday(hex(16), i + 1, 'done', team.slice(0, 40)));
  const t0 = performance.now();
  await a.sync();
  const took = performance.now() - t0;
  const b = phone(s, k);
  await b.sync();
  const y = await b.payroll.read();
  assert.deepEqual(y.team.people, team, 'the whole team');
  assert.equal((await a.payroll.read()).heads.length, KEEP_PAYDAYS, 'nothing dropped on the first phone');
  const newest = (await a.payroll.read()).heads.map((h) => h.id);
  assert.deepEqual(y.heads.map((h) => h.id), newest.slice(0, y.heads.length), 'the newest paydays that fit');
  const puts = s.puts;
  for (const p of [a, b, a]) await p.sync();
  assert.equal(s.puts, puts, 'settled, though one holds more than the other');
  assert.equal((await a.payroll.read()).heads.length, KEEP_PAYDAYS);
  const tight = fitted(bookKeys(k), { v: 1, payroll: { paydays: Array.from({ length: 8 }, (_, i) => payday(hex(16), 9 - i, 'done', team.slice(0, 3))) } }, 6000);
  assert.ok(tight.sealed.length <= 6000 && tight.book.payroll!.paydays![0].createdAt === 9);
  assert.throws(() => fitted(bookKeys(k), { v: 1, name: hex(9000) }, 6000), /too much/);
  ok(`200 people and ${KEEP_PAYDAYS} paydays fit: ${s.held.get(bookKeys(k).id)!.c.length} characters, ${y.heads.length} paydays, ${Math.round(took)} ms here`);
}

// 8. The one thing that must never happen: a payday that isn't over crossing over.
{
  const open = payday(hex(16), 5, 'running', [person('1', 'One')]);
  assert.equal(mergePayroll(undefined, { paydays: [open] }, { paydays: [open] }).paydays, undefined);
  ok('an unfinished payday is never taken in, whoever sends it');
}

// 9. An account deleted while a round is under way.
{
  const s = stand();
  const k = newKeys();
  const [a, b] = [phone(s, k), phone(s, k)];
  b.me.name = 'Duke';
  await b.people.change(OWNER, (x) => withPerson(x, '@yomi'));
  await b.sync();
  const get = s.get;
  s.get = async (id) => {
    const r = await get(id);
    a.signedIn = false;
    return r;
  };
  await assert.rejects(a.sync(), /Account changed/);
  assert.deepEqual([a.me.name, a.chain.size, a.disk.size], [null, 0, 0], 'nothing put back on the phone');
  s.get = get;
  a.signedIn = true;
  await a.sync();
  s.held.clear();
  const puts = s.puts;
  s.get = async () => {
    a.signedIn = false;
    return null;
  };
  await assert.rejects(a.sync(), /Account changed/);
  assert.deepEqual([s.puts, s.held.size], [puts, 0], 'nor filed again');
  ok('a round still going when the account is deleted writes nothing');
}
console.log(`${passed} passed`);
