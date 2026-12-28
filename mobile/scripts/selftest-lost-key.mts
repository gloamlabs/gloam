/**
 * A phone that has its sealed records and lost the key to them
 * (src/money/vault/lostKey.ts), with the app's own note store, payment journal
 * and payroll book.
 *
 *  - the balance is whole from the backup, and the phone can keep notes and send again
 *  - what can't be opened is put aside, still sealed, and goes with the account when it is deleted
 *  - a second account on the same phone comes back too, after the first made a new key
 *  - a payday that isn't over ends there, so nobody is paid twice, and says who may have been paid
 *  - a key that can't be read right now, or notes from a later app, change nothing
 *
 * Run: npx tsx scripts/selftest-lost-key.mts
 */
import './stub-images.mts';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import type { NewPaymentRun } from '../src/money/paymentRuns';
import type { Payroll } from '../src/money/payrollBook';
import type { KeyStore } from '../src/money/vault/keyStore';
import type { PhoneNote } from '../src/money/vault/seal';

const { createPaymentRunStore } = await import('../src/money/paymentRuns');
const { createPayrollBook, endedUnsure, PayrollGone } = await import('../src/money/payrollBook');
const { combineNotes, createNoteStore, NotesGone, unopenedSlot } = await import('../src/money/vault/notes');
const { phoneNotesNow } = await import('../src/money/vault/lostKey');
const { forgetAccount } = await import('../src/money/accountFunds');

const word = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as const;
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as const;
const [ME, OTHER, pool, asset] = [addr(1), addr(9), addr(2), addr(3)];
const hex = (n: number) => randomBytes(n).toString('hex');

const note = (n: number, more: Partial<PhoneNote> = {}) =>
  ({ id: `n${n}`, chainId: 8453, pool, asset, amountWei: String(n), commitment: word(n), nullifier: word(1000 + n), secret: word(2000 + n), createdAt: n, status: 'unspent', ...more }) as unknown as PhoneNote;
const payment = (account: string): NewPaymentRun => {
  const parts = [4, 3].map((amount, i) => {
    const pay = { secret: word(20 + i), commitment: word(30 + i), nullifier: word(40 + i), asset, amountWei: String(i ? 2 : 4) };
    const change = { secret: word(50 + i), commitment: word(60 + i), nullifier: word(70 + i), asset, amountWei: String(i ? 1 : 0) };
    return {
      input: { id: `note-${i}`, commitment: word(80 + i), nullifier: word(90 + i), amountWei: String(amount) }, amountWei: pay.amountWei, payment: pay, change, memo: '0xaabb' as const,
      relay: { action: 'transfer' as const, chainId: 84532, pool, root: word(100), proof: '0xaabb' as const, nullifier: word(90 + i), commitments: [pay.commitment, change.commitment] as [typeof pay.commitment, typeof pay.commitment] },
    };
  });
  return { id: hex(16), account, chainId: 84532, pool, asset, recipient: 'someone', totalWei: '6', createdAt: Date.now(), parts };
};
const payday = (): Payroll => ({
  v: 1, id: hex(16), createdAt: 1, chainId: 8453, pool, asset, symbol: 'USDC', decimals: 6, order: ['a', 'b', 'c'], status: 'paused', why: 'Stopped',
  rows: (['paid', 'paying', 'waiting'] as const).map((state, i) => ({ id: 'abc'[i], person: 'abc'[i], name: 'ABC'[i], to: '@a', tag: `gloamr1.${'a'.repeat(30)}`, amountWei: '5', state, runId: hex(16) })),
});

function phone() {
  const disk = new Map<string, string>();
  const slot = () => {
    const s = { held: null as Uint8Array | null, locked: false };
    const store: KeyStore = {
      get: async () => {
        if (s.locked) throw new Error('The phone is locked');
        return s.held;
      },
      set: async (k) => void (s.held = k),
      clear: async () => void (s.held = null),
    };
    return Object.assign(s, { store });
  };
  const [key, payKey] = [slot(), slot()];
  const blobs = { get: async (k: string) => disk.get(k) ?? null, set: async (k: string, v: string) => void disk.set(k, v), remove: async (k: string) => void disk.delete(k) };
  const account = (who: string) => {
    const notes = createNoteStore(who, key.store, blobs);
    const runs = createPaymentRunStore(who, key.store, blobs);
    const book = createPayrollBook(who, payKey.store, blobs);
    const endPayday = async () => {
      const p = await book.current().catch((e) => { if (e instanceof PayrollGone) return null; throw e; });
      if (p) await book.put(endedUnsure(p));
    };
    return { notes, runs, book, now: () => phoneNotesNow({ notes, runs, endPayday }) };
  };
  return { disk, key, payKey, blobs, account, aside: (who: string) => [...disk.keys()].filter((k) => k.startsWith(`${unopenedSlot(who)}:`)) };
}
const inBackup = [note(1), note(2)];
const total = (l: PhoneNote[]) => l.reduce((a, n) => a + BigInt(n.amountWei), 0n);
let passed = 0;
const ok = (what: string) => {
  passed++;
  console.log(`ok ${what}`);
};

{
  const p = phone();
  const me = p.account(ME);
  assert.deepEqual(await me.now(), [], 'a new phone has nothing, and nothing to put aside');
  await me.notes.add(inBackup);
  await me.runs.create(payment(ME));
  const before = new Map(p.disk);
  assert.equal((await me.now()).length, 2);
  assert.deepEqual([await me.notes.startOver(), await me.runs.startOver()], [false, false], 'what opens is never put aside');
  assert.deepEqual(p.disk, before);

  p.key.held = null;
  await assert.rejects(me.notes.list(), NotesGone);
  await assert.rejects(me.notes.add([note(3)]), NotesGone, 'as it was: nothing can be kept, so nothing can be sent');
  const mine = await me.now();
  assert.equal(total(combineNotes(inBackup, mine)), 3n, 'the balance is whole');
  assert.equal(await me.notes.add([note(3)]), 1);
  await me.runs.create(payment(ME));
  assert.equal((await me.runs.list()).length, 1, 'and it can send again');
  assert.equal(total(combineNotes(inBackup, await me.now())), 6n);
  assert.deepEqual(p.aside(ME).map((k) => p.disk.get(k)).sort(), [before.get(`gloam.phone-notes.v1:${ME}`), before.get(`gloam.payment-runs.v1:${ME}`)].sort(), 'put aside as they were');
  const settled = new Map(p.disk);
  await me.now();
  assert.deepEqual(p.disk, settled, 'once');
  await forgetAccount(ME, { ...p.blobs, all: async () => [...p.disk.keys()] }, p.key.store.clear);
  assert.deepEqual([[...p.disk.keys()], p.key.held], [[], null], 'a deleted account leaves nothing');
  ok('a lost key: the balance is whole, notes are kept and payments go again');
}
{
  const p = phone();
  const [me, other] = [p.account(ME), p.account(OTHER)];
  await me.notes.add([note(1)]);
  await other.notes.add([note(5)]);
  await other.runs.create(payment(OTHER));
  p.key.held = null;
  await me.now();
  await me.notes.add([note(7)]);
  await assert.rejects(other.notes.list(), NotesGone);
  await other.now();
  assert.equal(await other.notes.add([note(6)]), 1);
  await other.runs.create(payment(OTHER));
  assert.deepEqual([(await me.notes.list()).map((n) => n.id), (await other.notes.list()).map((n) => n.id)], [['n7'], ['n6']]);
  ok('a second account here comes back under the new key, apart from the first');
}
{
  const p = phone();
  const me = p.account(ME);
  await me.notes.add([note(1)]);
  await me.runs.create(payment(ME));
  const going = payday();
  await me.book.put(going);
  await me.book.saveTeam({ people: [{ id: 'a', name: 'A', to: '@a', amount: '5' }], chainId: 8453, symbol: 'USDC' });
  await me.now();
  assert.equal((await me.book.current())?.status, 'paused', 'left alone while the journal opens');
  p.key.held = null;
  assert.deepEqual(await me.now(), []);
  assert.equal(await me.book.current(), null, 'nothing to carry on with');
  const end = (await me.book.get(going.id))!;
  assert.deepEqual([end.status, end.why, end.rows.map((r) => [r.state, r.unsure])], ['ended', undefined, [['paid', undefined], ['left', true], ['left', undefined]]]);
  const f = await me.book.read();
  assert.deepEqual([f.heads[0].paid, f.heads[0].totalWei, f.team.people.length], [1, '5', 1], 'only what surely went out is counted, and the team stays');
  // Its own key gone too: there is no payday to carry on, so nothing to pay twice.
  const q = phone();
  const you = q.account(ME);
  await you.notes.add([note(1)]);
  await you.runs.create(payment(ME));
  await you.book.put(payday());
  q.key.held = q.payKey.held = null;
  assert.deepEqual(await you.now(), []);
  ok('a payday that isn’t over ends there: paid, not paid, and the one who may have been');
}
{
  const p = phone();
  const me = p.account(ME);
  await me.notes.add([note(1)]);
  const before = new Map(p.disk);
  p.key.locked = true;
  await assert.rejects(me.now(), /locked/);
  p.key.locked = false;
  assert.deepEqual([p.disk, (await me.now()).length], [before, 1], 'read again once it can be');
  // Closed after the journal went aside and before the notes did.
  await me.runs.create(payment(ME));
  p.key.held = null;
  await me.runs.startOver();
  assert.deepEqual(await me.now(), []);
  assert.equal(p.aside(ME).length, 2);
  ok('a key that can’t be read right now changes nothing, and closing halfway is finished next time');
}
console.log(`${passed} passed`);
