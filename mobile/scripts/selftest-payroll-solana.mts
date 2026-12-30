/**
 * A payday from Solana against a made-up chain, relay and storage: no network,
 * no real money. What it is here to show is one thing, tried every way it could
 * break: everyone is paid what they are owed, once, and no link with money in it
 * is ever lost.
 *
 *  - a payday from start to end: people together, links on their own, in pace
 *  - the app killed at every single write and every send, then opened again
 *  - lost answers, late ones, refusals, failures, a relay at its limit
 *  - the same money spent by something else while a payment is out
 *  - stopping, leaving someone out, ending one that can't be asked about
 *  - which transaction is ours, by what it made (scripts/chains/solanaMine.mjs)
 *  - who can be paid from where, in words, and from a file
 *
 * Run: EXPO_PUBLIC_MONEY_LIVE=1 EXPO_PUBLIC_MONEY_SEND_LIVE=1 npx tsx scripts/selftest-payroll-solana.mts
 */
import './stub-images.mts';

import assert from 'node:assert/strict';

import type { ChainMoveRecord } from '../src/money/chains/moves';
import type { Payroll, PayrollPerson } from '../src/money/payrollBook';
import type { SolanaPayrollDeps } from '../src/money/payrollSolana';
import type { KeyStore } from '../src/money/vault/keyStore';
import type { BlobStore } from '../src/money/vault/notes';

globalThis.fetch = async () => {
  throw new Error('A selftest tried to use the network');
};
const { SOLANA_ID } = await import('../src/money/chains/assets');
const { isMoveRecord, linkPaid, linkUnsent, recordMove, recordPayee, withMove } = await import('../src/money/chains/moves');
const { payToProblem } = await import('../src/money/payroll');
const { createPayrollBook, finished, headOf, slim } = await import('../src/money/payrollBook');
const { matchTeam, readPayrollText } = await import('../src/money/payrollFile');
const { draftChainPayroll, limitedFor, misfit } = await import('../src/money/payrollChain');
const { BATCH_MAX, checkSolanaPeople, GAP_MS, GIVE_UP_MS, leaveOutSolana, NO_APPROVAL, runSolanaPayroll } = await import('../src/money/payrollSolana');
const { holds, whoSpent } = await import('./chains/solanaMine.mjs');

const OWNER = '0x0000000000000000000000000000000000000001';
const usd = (n: number) => BigInt(Math.round(n * 1e6));
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** An address of its own for a number, 44 characters. */
const addr = (n: number, lead = 'P') => `${lead}${[...String(n).padStart(4, '0')].map((c) => B58[Number(c) + 9]).join('')}`.padEnd(44, 'x');
const ME = addr(0, 'M');
const ID = 'solana:me';
/** An expired blockhash: about a minute here, as there. */
const LIFE = 60_000;

let count = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  count++;
  console.log(`ok ${name}`);
}

type Tx = { sig: string; ins: string[]; pays: { to: string; amount: bigint }[]; change: bigint; until: number; landed: boolean; failed: boolean };
/** What the relay and the chain do with the next send. */
type Fate = 'land' | 'lost-landed' | 'lost' | 'late' | 'failed' | 'limit' | 'refuse' | 'dropped';
class Gone extends Error {}

/** One phone, one account, one chain. `kill` stops everything at the nth thing the app does, as if the phone died there. */
function world(start: bigint[]) {
  const data = new Map<string, string>();
  let clock = 1_800_000_000_000;
  let steps = 0;
  let killAt = 0;
  let dead = false;
  const step = () => {
    if (dead) throw new Gone('the app is gone');
    if (++steps === killAt) {
      dead = true;
      throw new Gone('the app is gone');
    }
  };
  /** Before and after: what happened may have happened with nobody told. */
  const around = async <T,>(job: () => T): Promise<T> => {
    step();
    const out = job();
    step();
    return out;
  };
  const blobs: BlobStore = {
    get: async (k) => {
      if (dead) throw new Gone('the app is gone');
      return data.get(k) ?? null;
    },
    set: (k, v) => around(() => void data.set(k, v)),
    remove: (k) => around(() => void data.delete(k)),
  };
  let key: Uint8Array | null = null;
  const keys: KeyStore = { get: async () => key, set: async (k) => void (key = k), clear: async () => void (key = null) };

  // ---- the chain
  let serial = 1;
  const notes = new Map<string, bigint>();
  const spentBy = new Map<string, string>();
  const paid = new Map<string, bigint[]>();
  const txs = new Map<string, Tx>();
  for (const v of start) notes.set(`n${serial++}`, v);
  const settleTx = (t: Tx) => {
    if (t.landed || t.failed || clock > t.until || t.ins.some((n) => spentBy.has(n))) return false;
    t.landed = true;
    for (const n of t.ins) {
      spentBy.set(n, t.sig);
      notes.delete(n);
    }
    for (const x of t.pays) paid.set(x.to, [...(paid.get(x.to) ?? []), x.amount]);
    if (t.change > 0n) notes.set(`n${serial++}`, t.change);
    return true;
  };
  const late: { at: number; t: Tx }[] = [];
  const tick = (ms: number) => {
    clock += ms;
    for (const x of late.splice(0)) if (x.at <= clock) settleTx(x.t);
      else late.push(x);
  };

  // ---- Gloam's relay and the page
  const fates: Fate[] = [];
  const sends: { at: number; people: number }[] = [];
  let page = new Map<string, Tx>();
  let lookFails = 0;
  let maxPeople = BATCH_MAX;
  let ran = 0;
  let onSend: ((t: Tx) => void) | null = null;

  // ---- what this phone keeps of the account
  const MOVES = 'moves';
  const kept = (): ChainMoveRecord[] => JSON.parse(data.get(MOVES) ?? '[]');
  const edit = async (f: (l: ChainMoveRecord[]) => ChainMoveRecord[]) => {
    const next = f(kept());
    assert.ok(next.every(isMoveRecord), 'every record kept is one it would read back');
    await blobs.set(MOVES, JSON.stringify(next));
  };

  const book = createPayrollBook(OWNER, keys, blobs);
  let who: string | null = OWNER;
  const deps: Omit<SolanaPayrollDeps, 'shouldStop' | 'onChange'> = {
    book,
    currentAccount: () => who,
    now: () => clock,
    sleep: async (ms) => {
      if (dead) throw new Gone('the app is gone');
      tick(ms);
      if (++ran > 20_000) throw new Error('it never ends');
    },
    build: async (asset, people) => {
      if (dead) throw new Gone('the app is gone');
      assert.equal(asset, 'usdc');
      assert.ok(people.length <= BATCH_MAX);
      if (people.length > maxPeople) return { state: 'too_big', snapshot: null };
      for (const x of people) if (x.link) assert.equal(x.link, kept().find((r) => r.to === x.to)?.link, 'a link is kept before money moves for it');
      const need = people.reduce((s, x) => s + x.amount, 0n);
      const ins: string[] = [];
      let have = 0n;
      for (const [n, v] of notes) {
        if (have >= need) break;
        ins.push(n);
        have += v;
      }
      if (have < need) throw new Error('Not enough USDC in this private account.');
      const sig = addr(serial++, 'T');
      const t: Tx = { sig, ins, pays: people.map((x) => ({ to: x.to, amount: x.amount })), change: have - need, until: clock + LIFE, landed: false, failed: false };
      txs.set(sig, t);
      page = new Map([[`batch-${sig}`, t]]);
      return { state: 'built', batch: `batch-${sig}`, nullifiers: ins, blockhash: String(t.until), message: sig, snapshot: null };
    },
    drop: async (batch) => page.delete(batch),
    send: async (batch) => {
      step();
      const t = page.get(batch);
      if (!t) throw new Error('That payment is not in this page any more.');
      page.delete(batch);
      sends.push({ at: clock, people: t.pays.length });
      onSend?.(t);
      const fate = fates.shift() ?? 'land';
      if (fate === 'limit') return { state: 'refused', status: 429, message: 'Too many.', snapshot: null };
      if (fate === 'refuse') return { state: 'refused', status: 400, message: 'The relay said no.', snapshot: null };
      if (fate === 'land' || fate === 'lost-landed') settleTx(t);
      if (fate === 'late') late.push({ at: clock + 20_000, t });
      if (fate === 'failed') t.failed = true;
      step();
      if (fate === 'lost' || fate === 'lost-landed') throw new Error('It may still go through.');
      if (fate === 'dropped') t.failed = false;
      return { state: t.landed ? 'landed' : fate === 'failed' ? 'failed' : 'pending', signature: t.sig, snapshot: null };
    },
    look: async (b) => {
      if (dead) throw new Gone('the app is gone');
      if (lookFails > 0) {
        lookFails--;
        throw new Error('Solana is slow to answer. Try again.');
      }
      const t = txs.get(b.message)!;
      if (b.signature) assert.equal(b.signature, t.sig);
      if (t.landed) return { state: 'landed', signature: t.sig, snapshot: null };
      if (t.failed && b.signature) return { state: 'failed', snapshot: null };
      if (b.nullifiers.some((n) => spentBy.has(n)) || clock > Number(b.blockhash)) return { state: 'dropped', snapshot: null };
      return { state: 'pending', snapshot: null };
    },
    makeLink: async (asset, amount) => {
      const n = serial++;
      const to = addr(n, 'L');
      const units = amount.toString();
      await edit((l) => withMove(l, { v: 1, chain: 'solana', tx: to, kind: 'link', asset, amount: units, got: units, fee: '0', to, at: clock, explorer: null, usd: null, link: `https://www.gloam.trade/c#sol=${addr(n, 'K')}` }));
      return to;
    },
    linkAt: async (to) => {
      if (dead) throw new Gone('the app is gone');
      return kept().find((r) => r.kind === 'link' && r.to === to)?.link ?? null;
    },
    unmakeLink: (to) => edit((l) => linkUnsent(l, to)),
    landed: async (p, rows, tx) => {
      const explorer = `https://solscan.io/tx/${tx}`;
      for (const r of rows) if (r.linkTo) await edit((l) => linkPaid(l, r.linkTo!, { tx, fee: '0', explorer, at: clock }));
      const people = rows.filter((r) => r.tag);
      if (!people.length) return;
      const units = people.reduce((s, r) => s + BigInt(r.amountWei), 0n).toString();
      await edit((l) => withMove(l, { v: 1, chain: 'solana', tx, kind: 'out', asset: p.asset, amount: units, got: units, fee: '0', to: people[0].tag!, at: clock, explorer, usd: null, ...(people.length > 1 ? { people: people.length } : {}) }));
    },
  };
  return {
    book, deps, fates, sends, paid, txs, notes, kept, tick,
    clock: () => clock,
    steps: () => steps,
    kill: (n: number) => {
      steps = 0;
      killAt = n;
    },
    dead: () => dead,
    reopen: () => {
      dead = false;
      killAt = 0;
      page = new Map();
    },
    set lookFails(n: number) {
      lookFails = n;
    },
    set maxPeople(n: number) {
      maxPeople = n;
    },
    set who(v: string | null) {
      who = v;
    },
    set onSend(f: ((t: Tx) => void) | null) {
      onSend = f;
    },
    spendElsewhere: (n: string, back: bigint) => {
      spentBy.set(n, 'other');
      notes.delete(n);
      if (back > 0n) notes.set(`n${serial++}`, back);
    },
  };
}
type World = ReturnType<typeof world>;

const person = (n: number, amount: string, link = false): PayrollPerson => ({ id: `p${n}`, name: `Person ${n}`, to: link ? '' : addr(n), amount });
const team = (people: number, links: number) => [...Array.from({ length: people }, (_, i) => person(i + 1, `${100 + i}.5`)), ...Array.from({ length: links }, (_, i) => person(900 + i, `${50 + i}`, true))];
const tagsOf = (people: PayrollPerson[]) => new Map(people.filter((x) => x.to).map((x) => [x.id, x.to]));
const total = (people: PayrollPerson[]) => people.reduce((s, x) => s + usd(Number(x.amount)), 0n);

async function begin(w: World, people: PayrollPerson[]) {
  const p = draftChainPayroll({ place: 'solana', people, tags: tagsOf(people), account: { id: ID, address: ME }, symbol: 'USDC', balance: [...w.notes.values()].reduce((s, v) => s + v, 0n), now: w.clock() });
  await w.book.put(p);
  return p;
}
const go = (w: World, id: string, more: Partial<SolanaPayrollDeps> = {}) => runSolanaPayroll(id, { ...w.deps, ...more });

/** Everyone in `people` has exactly what they are owed, in one payment, and nobody else has anything. */
function exactly(w: World, p: Payroll, people: PayrollPerson[], what = '') {
  const want = new Map<string, bigint>();
  for (const x of people) {
    const row = p.rows.find((r) => r.person === x.id)!;
    assert.equal(row.state, 'paid', `${what} ${x.name} is ${row.state}`);
    want.set(x.to || row.linkTo!, usd(Number(x.amount)));
  }
  assert.deepEqual([...w.paid.keys()].sort(), [...want.keys()].sort(), `${what} who was paid`);
  for (const [to, amount] of want) assert.deepEqual(w.paid.get(to), [amount], `${what} ${to}`);
  // Activity says the same: one row per transaction that landed, and every link with money in it is kept, under its payment.
  const rows = w.kept();
  const landed = [...w.txs.values()].filter((t) => t.landed);
  assert.deepEqual(rows.filter((r) => r.tx !== r.to).map((r) => r.tx).sort(), landed.map((t) => t.sig).sort(), `${what} Activity`);
  for (const t of landed) {
    const r = rows.find((x) => x.tx === t.sig)!;
    assert.equal(BigInt(r.amount), t.pays.reduce((s, x) => s + x.amount, 0n));
    assert.equal(r.people, t.pays.length > 1 ? t.pays.length : undefined);
  }
}

await test('a payday from start to end: together up to fifteen, links on their own, and never more than nine a minute', async () => {
  const people = team(17, 2);
  const w = world([usd(1500), usd(900)]);
  const p = await begin(w, people);
  const stages: string[] = [];
  const out = await go(w, p.id, { onChange: (_, now) => now && stages.push(`${now.stage}:${now.rows.length}`) });
  assert.equal(out.status, 'done');
  exactly(w, out, people);
  assert.deepEqual(w.sends.map((s) => s.people), [15, 2, 1, 1]);
  for (let i = 1; i < w.sends.length; i++) assert.ok(w.sends[i].at - w.sends[i - 1].at >= GAP_MS);
  assert.ok(stages.includes('proof:15') && stages.includes('sending:15'));
  assert.equal(out.batch, undefined);
  assert.equal([...w.notes.values()].reduce((s, v) => s + v, 0n), usd(2400) - total(people));
  assert.deepEqual([headOf(out).people, headOf(out).paid, headOf(out).totalWei], [19, 19, total(people).toString()]);
  // Again: over is over.
  await go(w, p.id);
  assert.equal(w.sends.length, 4);
});

await test('the app killed at every write and every send, whatever became of the send, then opened again', async () => {
  const people = team(3, 2);
  let tried = 0;
  for (const fate of ['land', 'lost-landed', 'lost', 'late', 'dropped'] as Fate[]) {
    for (const where of [0, 1, 2]) {
      for (let n = 1; ; n++) {
        const w = world([usd(400), usd(300)]);
        const p = await begin(w, people);
        for (let i = 0; i < where; i++) w.fates.push('land');
        w.fates.push(fate);
        w.kill(n);
        const first = await go(w, p.id).catch(() => null);
        const died = w.dead();
        w.reopen();
        const at = `${fate} ${where} kill ${n}`;
        let out = first && !died ? first : await go(w, p.id);
        // One that stopped to say something carries on when asked.
        for (let i = 0; i < 4 && !finished(out.status); i++) out = await go(w, p.id);
        assert.equal(out.status, 'done', `${at}: ${out.why}`);
        exactly(w, out, people, at);
        tried++;
        if (!died) break;
        assert.ok(n < 400);
      }
    }
  }
  assert.ok(tried > 300, `${tried} places`);
});

await test('killed twice: once, and again at every place on the way back', async () => {
  const people = team(2, 1);
  for (let a = 1; ; a += 3) {
    let over = false;
    for (let b = 1; ; b++) {
      const w = world([usd(400)]);
      const p = await begin(w, people);
      w.fates.push('lost-landed', 'lost');
      w.kill(a);
      await go(w, p.id).catch(() => null);
      if (!w.dead()) {
        over = true;
        break;
      }
      w.reopen();
      w.kill(b);
      await go(w, p.id).catch(() => null);
      const again = w.dead();
      w.reopen();
      let out = await go(w, p.id);
      for (let i = 0; i < 4 && !finished(out.status); i++) out = await go(w, p.id);
      exactly(w, out, people, `kill ${a} then ${b}`);
      if (!again) break;
    }
    if (over) break;
  }
});

await test('an answer that was lost: found when it landed, and paid again only once it never can', async () => {
  const people = team(4, 0);
  const landed = world([usd(1000)]);
  const p = await begin(landed, people);
  landed.fates.push('lost-landed');
  exactly(landed, await go(landed, p.id), people);
  assert.equal(landed.sends.length, 1);

  const never = world([usd(1000)]);
  const q = await begin(never, people);
  never.fates.push('lost');
  const from = never.clock();
  exactly(never, await go(never, q.id), people);
  assert.equal(never.sends.length, 2);
  assert.ok(never.sends[1].at - from > LIFE, 'only after its blockhash ran out');

  const late = world([usd(1000)]);
  const r = await begin(late, people);
  late.fates.push('late');
  exactly(late, await go(late, r.id), people);
  assert.equal(late.sends.length, 1);
});

await test('one Solana failed, and one it dropped twice: it stops and says so, and carries on', async () => {
  const people = team(2, 0);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  w.fates.push('failed');
  let out = await go(w, p.id);
  assert.match(out.why!, /failed on Solana/);
  assert.deepEqual([out.status, out.rows.map((r) => r.state), out.batch], ['paused', ['waiting', 'waiting'], undefined]);
  w.fates.push('dropped', 'dropped');
  out = await go(w, p.id);
  assert.match(out.why!, /twice/);
  assert.equal(w.paid.size, 0);
  exactly(w, await go(w, p.id), people);
});

await test('the relay at its limit: it waits for the next minute, and stops after a while', async () => {
  const people = team(2, 0);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  w.fates.push('limit', 'limit');
  exactly(w, await go(w, p.id), people);
  assert.equal(w.sends.length, 3);
  assert.ok(w.sends[1].at - w.sends[0].at >= limitedFor(1, w.sends[0].at));
  const full = world([usd(1000)]);
  const q = await begin(full, people);
  full.fates.push(...Array.from({ length: 7 }, (): Fate => 'limit'));
  const out = await go(full, q.id);
  assert.match(out.why!, /at its limit/);
  assert.ok(out.rows.every((r) => r.state === 'waiting') && !out.batch);
  exactly(full, await go(full, q.id), people);
  const no = world([usd(1000)]);
  const r = await begin(no, people);
  no.fates.push('refuse');
  assert.equal((await go(no, r.id)).why, 'The relay said no.');
  assert.equal(no.paid.size, 0);
});

await test('too much for one transaction: fewer at a time, down to one', async () => {
  const people = team(9, 0);
  const w = world([usd(1000), usd(1000)]);
  w.maxPeople = 3;
  const p = await begin(w, people);
  exactly(w, await go(w, p.id), people);
  assert.ok(w.sends.every((s) => s.people <= 3));
  const none = world([usd(1000)]);
  none.maxPeople = 0;
  const q = await begin(none, team(1, 0));
  assert.match((await go(none, q.id)).why!, /too many small pieces to pay Person 1/);
});

await test('its money spent by something else while it was out: known not to be this payment, and paid once more', async () => {
  const people = team(3, 0);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  w.fates.push('lost');
  w.onSend = (t) => {
    w.onSend = null;
    // Another payment takes the very same money first.
    w.spendElsewhere(t.ins[0], usd(700));
  };
  const out = await go(w, p.id);
  exactly(w, out, people);
  assert.equal(w.sends.length, 2);
});

await test('Solana not answering is never an answer', async () => {
  const people = team(3, 0);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  w.fates.push('lost-landed');
  w.lookFails = 3;
  exactly(w, await go(w, p.id), people);
  const long = world([usd(1000)]);
  const q = await begin(long, people);
  long.fates.push('lost-landed');
  long.lookFails = 5;
  const out = await go(long, q.id);
  assert.match(out.why!, /slow to answer/);
  assert.ok(out.batch && out.rows.every((r) => r.state === 'paying'), 'it stays open');
  exactly(long, await go(long, q.id), people);
  assert.equal(long.sends.length, 1);
});

await test('stopping between two, and while Solana hasn’t said', async () => {
  const people = team(2, 2);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  let out = await go(w, p.id, { shouldStop: () => w.sends.length >= 1 });
  assert.deepEqual([out.status, out.why, w.sends.length], ['paused', undefined, 1]);
  assert.deepEqual(out.rows.map((r) => r.state), ['paid', 'paid', 'waiting', 'waiting']);
  w.fates.push('dropped');
  const at = w.clock();
  out = await go(w, p.id, { shouldStop: () => w.sends.length >= 2 });
  assert.equal(out.status, 'paused');
  assert.ok(w.clock() - at < 4 * 60_000);
  exactly(w, await go(w, p.id), people);
});

await test('leaving someone out, and ending it: a link that was never paid goes with them', async () => {
  const people = team(2, 2);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  await go(w, p.id, { shouldStop: () => w.sends.length >= 1 });
  w.fates.push('refuse');
  let out = await go(w, p.id);
  const first = out.rows[2];
  assert.ok(first.linkTo && w.kept().some((r) => r.to === first.linkTo));
  out = await leaveOutSolana(p.id, first.id, w.deps);
  assert.deepEqual([out.status, out.rows.map((r) => r.state)], ['paused', ['paid', 'paid', 'left', 'waiting']]);
  assert.ok(!w.kept().some((r) => r.to === first.linkTo), 'nothing is in it, so it is not kept');
  out = await leaveOutSolana(p.id, 'rest', w.deps);
  assert.equal(out.status, 'ended');
  assert.equal(w.paid.size, 2);
  const none = world([usd(1000)]);
  const q = await begin(none, people);
  assert.equal((await leaveOutSolana(q.id, 'rest', none.deps)).status, 'ended');
  assert.equal(none.sends.length, 0);
});

await test('one that may still land can’t be left out; asked about first, it is what it is', async () => {
  const people = team(3, 0);
  const open = async (fate: Fate) => {
    const w = world([usd(1000)]);
    const p = await begin(w, people);
    w.fates.push(fate);
    w.kill(0);
    // The app closes right after the send.
    const steps = w.steps();
    let sent = -1;
    w.onSend = () => (sent = w.steps());
    void steps;
    const q = await go(w, p.id, { shouldStop: () => sent >= 0, look: async () => { throw new Error('Solana is slow to answer. Try again.'); } });
    assert.ok(q.batch, fate);
    return { w, p: q };
  };
  const live = await open('dropped');
  live.w.txs.forEach((t) => (t.until = live.w.clock() + LIFE));
  const b = (await live.w.book.get(live.p.id))!.batch!;
  await live.w.book.put({ ...(await live.w.book.get(live.p.id))!, batch: { ...b, blockhash: String(live.w.clock() + LIFE) } });
  await assert.rejects(leaveOutSolana(live.p.id, 'rest', live.w.deps), /may still go through/);
  assert.ok((await live.w.book.get(live.p.id))!.batch, 'still open');
  live.w.tick(2 * LIFE);
  const ended = await leaveOutSolana(live.p.id, 'rest', live.w.deps);
  assert.deepEqual([ended.status, ended.rows.map((r) => r.state), ended.rows.some((r) => r.unsure)], ['ended', ['left', 'left', 'left'], false]);

  const there = await open('lost-landed');
  const one = await leaveOutSolana(there.p.id, there.p.rows[0].id, there.w.deps);
  assert.equal(one.status, 'done');
  exactly(there.w, one, people);
  const both = await open('lost-landed');
  assert.equal((await leaveOutSolana(both.p.id, 'rest', both.w.deps)).status, 'done', 'everyone was paid, so it wasn’t cut short');
});

await test('one nobody can say anything about any more: ended after ten minutes, said to be unsure, its links kept', async () => {
  const people = team(0, 2);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  const dumb = { ...w.deps, look: async () => { throw new Error('That account is not on this phone.'); } };
  w.fates.push('lost-landed');
  const out = await runSolanaPayroll(p.id, dumb);
  assert.match(out.why!, /not on this phone/);
  await assert.rejects(leaveOutSolana(p.id, 'rest', dumb), /may still go through/);
  w.tick(GIVE_UP_MS);
  await assert.rejects(leaveOutSolana(p.id, out.rows[0].id, dumb), /not on this phone/);
  const ended = await leaveOutSolana(p.id, 'rest', dumb);
  assert.deepEqual([ended.status, ended.rows.map((r) => [r.state, r.unsure])], ['ended', [['left', true], ['left', undefined]]]);
  assert.ok(w.kept().some((r) => r.to === out.rows[0].linkTo), 'there may be money in it');
});

await test('someone who has to approve, another account, nobody to pay', async () => {
  const people = team(2, 0);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  await w.book.saveApprovers(() => [{ kind: 'name', name: 'ada', holder: '0x00000000000000000000000000000000000000Ad' }], w.clock());
  assert.equal((await go(w, p.id)).why, NO_APPROVAL);
  assert.equal(w.sends.length, 0);
  const other = world([usd(1000)]);
  const q = await begin(other, people);
  other.onSend = () => (other.who = '0x0000000000000000000000000000000000000002');
  const out = await go(other, q.id);
  assert.match(out.why!, /active account changed/);
  other.who = OWNER;
  exactly(other, await go(other, q.id), people);
  const short = world([usd(1000)]);
  const r = await begin(short, people);
  short.notes.clear();
  assert.match((await go(short, r.id)).why!, /Not enough USDC/);
});

await test('what is written down: the batch before it goes, and none of it in a copy', async () => {
  const people = team(2, 1);
  const w = world([usd(1000)]);
  const p = await begin(w, people);
  w.onSend = (t) => {
    if (t.pays.length !== 2) return;
    void w.book.get(p.id).then((q) => assert.deepEqual([q!.batch!.message, q!.batch!.nullifiers, q!.rows.map((r) => r.state)], [t.sig, t.ins, ['paying', 'paying', 'waiting']]));
  };
  const out = await go(w, p.id);
  const copy = slim(out);
  assert.deepEqual([copy.account, copy.batch, copy.sentAt, copy.rows.some((r) => r.linkTo || r.tag)], [undefined, undefined, undefined, false]);
  assert.equal(copy.chainId, SOLANA_ID);
});

await test('who can be paid from where, in words', async () => {
  const sol = addr(1);
  const tag = '@ada';
  assert.equal(misfit([{ name: 'Ada', to: sol }, { name: 'Ben', to: '' }], 'solana'), null);
  assert.match(misfit([{ name: 'Ada', to: tag }], 'solana')!, /^Ada has no Solana address here/);
  assert.match(misfit([{ name: 'Me', to: ME }], 'solana', ME)!, /your own Solana account/);
  assert.match(misfit([{ name: 'Ada', to: tag }, { name: 'Ben', to: sol }], null)!, /^Ben is paid on Solana/);
  assert.equal(misfit([{ name: 'Ada', to: tag }, { name: 'Ben', to: '' }], null), null);
  assert.match(payToProblem(sol)!, /Solana address/);
  assert.equal(payToProblem(sol, { too: ['solana'] }), null);
  assert.equal(payToProblem(tag, { too: ['solana'] }), null);
  assert.equal(payToProblem('', { only: 'solana' }), null);
  assert.match(payToProblem(tag, { only: 'solana' })!, /paid from Solana/);
  assert.match(payToProblem('0x4c1D000000000000000000000000000000007e1a', { only: 'solana' })!, /paid from Solana/);

  const people = [person(1, '5'), person(2, '6'), person(3, '7', true)];
  const asked: string[][] = [];
  const got = await checkSolanaPeople(people, ME, async (owners) => (asked.push(owners), Object.fromEntries(owners.map((o) => [o, true]))));
  assert.deepEqual([...got], [['p1', addr(1)], ['p2', addr(2)]]);
  assert.deepEqual(asked, [[addr(1), addr(2)]]);
  await assert.rejects(checkSolanaPeople(people, ME, async () => ({ [addr(1)]: true })), /^SpendRefused: Person 2 has no private account|Person 2 has no private account/);
  assert.equal((await checkSolanaPeople([person(3, '7', true)], ME, async () => assert.fail('nobody to ask about'))).size, 0);

  const draft = (list: PayrollPerson[], balance = usd(100), symbol = 'USDC', tags = tagsOf(list)) => draftChainPayroll({ place: 'solana', people: list, tags, account: { id: ID, address: ME }, symbol, balance });
  assert.throws(() => draft(people, usd(17)), /1 USDC short on Solana/);
  assert.throws(() => draft([]), /Add someone/);
  assert.throws(() => draft(people, usd(100), 'SOL'), /from dollars/);
  assert.throws(() => draft(people, usd(100), 'USDC', new Map([['p1', addr(9)], ['p2', addr(2)]])), /not checked/);
  assert.throws(() => draft([{ ...person(1, '5'), to: '@ada' }]), /no Solana address/);
  assert.equal(draft(people).rows[2].tag, undefined);
});

await test('a file with Solana addresses in it: somewhere to pay where Solana can pay, a public wallet where it can’t', () => {
  const csv = `Name,Amount,Solana address\nAda,5,${addr(1)}\nBen,6,`;
  const on = readPayrollText(csv, ['solana']);
  assert.ok(!('error' in on));
  assert.deepEqual([on.rows.map((r) => r.to), on.wallets], [[addr(1), ''], 0]);
  const off = readPayrollText(csv);
  assert.ok(!('error' in off));
  assert.deepEqual([off.rows.map((r) => r.to), off.wallets], [['', ''], 1]);
  const bare = readPayrollText(`Ada\t5\t${addr(1)}\nBen\t6\t@ben`, ['solana']);
  assert.ok(!('error' in bare));
  assert.deepEqual(bare.rows.map((r) => r.to), [addr(1), '@ben']);
  assert.equal(matchTeam(on.rows, [person(1, '3')]).people[0].was, '3');
});

await test('its row in Activity: one payment to several people, with nobody to offer again', () => {
  const r: ChainMoveRecord = { v: 1, chain: 'solana', tx: addr(5, 'T'), kind: 'out', asset: 'usdc', amount: '9000000', got: '9000000', fee: '0', to: addr(1), at: 5, explorer: null, usd: null, people: 4 };
  assert.ok(isMoveRecord(r));
  const m = recordMove(r);
  assert.deepEqual([m.who, m.usd, m.account?.fee], ['Payroll, 4 people', 9, 'Free']);
  assert.match(m.account!.sees, /theirs show on chain/);
  assert.equal(recordPayee(r), null);
  assert.ok(recordPayee({ ...r, people: undefined }));
  for (const people of [1, 16, 2.5]) assert.ok(!isMoveRecord({ ...r, people }));
  assert.ok(isMoveRecord({ ...r, chain: 'starknet', people: 28 }) && !isMoveRecord({ ...r, chain: 'starknet', people: 29 }) && !isMoveRecord({ ...r, chain: 'stellar', people: 2 }));
});

await test('which transaction is ours: by what it made, never by whose money it spent', () => {
  const b = (...x: number[]) => Uint8Array.from(x);
  const [n1, n2, h1, h2, h3] = [b(1, 1), b(2, 2), b(9, 8, 7), b(6, 5, 4), b(3, 3, 3)];
  const message = b(0, ...n1, ...n2, 0, ...h1, 0, ...h2);
  const t = (signature: string, nullifiers: Uint8Array[], made: Uint8Array[]) => ({ signature, events: [{ nullifiers, outputSlots: made.map((hash) => ({ outputContext: { hash } })) }] });
  assert.ok(holds(message, h2) && !holds(message, h3) && !holds(message, b()));
  assert.deepEqual(whoSpent([t('S', [n1, n2], [h1, h2])], [n1, n2], message), { who: 'ours', signature: 'S' });
  assert.deepEqual(whoSpent([t('X', [n1], [h3])], [n1, n2], message), { who: 'other' });
  assert.deepEqual(whoSpent([t('X', [n1], [h1, h3])], [n1, n2], message), { who: 'other' }, 'one output of ours is not all of them');
  assert.deepEqual(whoSpent([t('X', [n1], [h3]), t('S', [n2], [h1, h2])], [n1, n2], message), { who: 'ours', signature: 'S' });
  assert.equal(whoSpent([t('Y', [b(7, 7)], [h1])], [n1], message), null);
  assert.equal(whoSpent([t('Z', [n1], [])], [n1], message), null, 'one that says nothing of what it made');
  assert.equal(whoSpent([], [n1], message), null);
  assert.equal(whoSpent(undefined, [n1], message), null);
});

console.log(`\n${count} passed`);
