/**
 * Payroll on the phone against a made-up vault, relay and storage: no network,
 * no real money. What it is here to show is one thing, tried every way it could
 * break: everyone is paid what they are owed, once.
 *
 *  - which pieces of a balance cover a payday, and in what order
 *  - a payday from start to end: private payments, one in parts, a claim link
 *  - the app killed at every single write and every post, then opened again
 *  - lost answers, refusals, a balance spent elsewhere, names that moved
 *  - stopping, leaving someone out, ending early
 *  - its gas: paid first, once, and only at a price that was shown
 *  - a second person's approval: before it, after it, and when it runs out
 *  - what is stored says nothing without its key
 *
 * Run: EXPO_PUBLIC_MONEY_LIVE=1 EXPO_PUBLIC_MONEY_SEND_LIVE=1 npx tsx scripts/selftest-payroll.mts
 */
import assert from 'node:assert/strict';
import Module from 'node:module';
import { generateReceiveKey } from '@gloamtrade/sdk';
import type { Hex, PublicClient } from 'viem';

import type { BackupServer } from '../src/money/backupWrite';
import type { Payroll, PayrollPerson } from '../src/money/payrollBook';
import type { GasServer } from '../src/money/payrollGas';
import type { SpendDeps, SpendEngine } from '../src/money/spend';
import type { KeyStore } from '../src/money/vault/keyStore';
import type { BlobStore } from '../src/money/vault/notes';
import type { PhoneNote } from '../src/money/vault/seal';

(Module as unknown as { _extensions: Record<string, (m: { exports: unknown }) => void> })._extensions['.png'] = (m) => {
  m.exports = 1;
};
assert.equal(process.env.EXPO_PUBLIC_MONEY_SEND_LIVE, '1', 'Run with the synthetic-test send flags');
globalThis.fetch = async () => {
  throw new Error('A selftest tried to use the network');
};
const { MONEY_NETWORKS } = await import('../src/money/config');
const { sealBackup } = await import('../src/money/backupWrite');
const { keysFromSecret } = await import('../src/money/recovery');
const { createPaymentRunStore, unfinished } = await import('../src/money/paymentRuns');
const { openPayments } = await import('../src/money/multiSend');
const { createPayrollBook, finished, PayrollGone, headOf } = await import('../src/money/payrollBook');
const { draftPayroll, leaveOut, payOrder, payToProblem, personProblem, resolvePeople, runPayroll, untold, weiOf } = await import('../src/money/payroll');
const { PAYROLL_GAS_TO } = await import('../src/money/payrollGas');
const { RelayError } = await import('../src/money/spend');
const { availableNotes, withSpendLock } = await import('../src/money/spendReservations');
const { createNoteStore } = await import('../src/money/vault/notes');
const { sentMoves } = await import('../src/money/history');
const { linkFromNote } = await import('../src/money/sentLinks');

const w = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex;
const owner = '0x0000000000000000000000000000000000000001' as const;
const net = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
const token = net.stables.find((t) => t.symbol === 'USDC')!;
const usd = (n: number) => BigInt(Math.round(n * 1e6));
const [ada, ben, dee, other] = await Promise.all([generateReceiveKey(), generateReceiveKey(), generateReceiveKey(), generateReceiveKey()]);
const TEAM: PayrollPerson[] = [
  { id: 'p-ada', name: 'Ada', to: '@ada', amount: '1400', note: 'December' },
  { id: 'p-ben', name: 'Ben', to: ben.tag, amount: '900' },
  { id: 'p-cee', name: 'Cee', to: '', amount: '1100' },
  { id: 'p-dee', name: 'Dee', to: dee.tag, amount: '1800' },
];
const OWED: Record<string, bigint> = { [ada.tag]: usd(1400), [ben.tag]: usd(900), [dee.tag]: usd(1800), link: usd(1100) };
const START = [usd(2500), usd(1500), usd(1300)];

let count = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  await fn();
  count++;
  console.log(`ok ${name}`);
}

/** One phone, one vault. `kill` stops everything at the nth thing the app does, as if the phone died there. */
function world(start: bigint[] = START) {
  let serial = 1000;
  const data = new Map<string, string>();
  let steps = 0;
  let killAt = 0;
  let dead = false;
  const step = () => {
    if (dead) throw new Error('the app is gone');
    if (++steps === killAt) {
      dead = true;
      throw new Error('the app is gone');
    }
  };
  const blobs: BlobStore = {
    get: async (k) => {
      if (dead) throw new Error('the app is gone');
      return data.get(k) ?? null;
    },
    set: async (k, v) => {
      step();
      data.set(k, v);
    },
    remove: async (k) => {
      step();
      data.delete(k);
    },
  };
  const notesKey: KeyStore = { get: async () => new Uint8Array(32).fill(7), set: async () => {}, clear: async () => {} };
  let payKey: Uint8Array | null = null;
  const payrollKey: KeyStore = {
    get: async () => payKey,
    set: async (k) => {
      payKey = k;
    },
    clear: async () => {
      payKey = null;
    },
  };
  const recovery = keysFromSecret(new Uint8Array(32).fill(8));
  let remote = { c: sealBackup(recovery, { v: 1, savedAt: 1, notes: [] }), n: 0, t: 1 };
  const backup: BackupServer = {
    get: async () => remote,
    put: async (b) => {
      step();
      remote = { c: b.c, n: b.n, t: 1 };
      return { status: 200, data: { n: b.n, t: 1 } };
    },
  };
  // the vault
  const spent = new Set<string>();
  const seen = new Set<string>();
  const receipts = new Map<Hex, 'success' | 'reverted'>();
  const made = new Map<string, { to: string; amount: bigint; note?: string }>();
  const messages: string[] = [];
  const nullifiers = new Map<string, Hex>();
  const plans = { lose: 0, refuse: 0, revert: 0, slow: 0, noMemo: false, refuseOut: 0 };
  const posted: Record<string, unknown>[] = [];
  const treasury: { amount: bigint; nullifier: string }[] = [];
  const amounts = new Map<string, bigint>();
  const input = (i: number, amount: bigint): PhoneNote => {
    const n: PhoneNote = { id: `in-${i}`, chainId: net.chainId, pool: net.pool, asset: token.address, amountWei: amount.toString(), commitment: w(i), nullifier: w(100 + i), secret: w(200 + i), createdAt: 1, status: 'open', source: 'local' };
    nullifiers.set(n.commitment, n.nullifier as Hex);
    amounts.set(n.nullifier!, amount);
    seen.add(n.commitment);
    return n;
  };
  const engine = {
    proveSend: async (_pool: unknown, kind: unknown, note: { commitment: string; amountWei: string }, opts: { amountPayWei: bigint; tag?: string; payNote?: string; asLink?: boolean }) => {
      if (dead) throw new Error('the app is gone');
      const out = (amount: bigint) => {
        const n = { commitment: w(serial++), nullifier: w(serial++), secret: w(serial++), amountWei: amount.toString(), asset: token.address };
        nullifiers.set(n.commitment, n.nullifier);
        amounts.set(n.nullifier, amount);
        return n;
      };
      const payment = out(opts.amountPayWei);
      const change = out(BigInt(note.amountWei) - opts.amountPayWei);
      if (kind !== 'self') made.set(payment.commitment, { to: opts.asLink ? 'link' : opts.tag!, amount: opts.amountPayWei, note: opts.payNote });
      const nf = nullifiers.get(note.commitment)!;
      return {
        relay: { action: 'transfer', chainId: net.chainId, pool: net.pool, proof: '0xaabb', root: w(50), nullifier: nf, commitments: [payment.commitment, change.commitment] },
        root: w(50), nullifier: nf, paymentCommitment: payment.commitment, payment, change,
        ...(opts.asLink ? { claimBody: `gloam1.${payment.secret.slice(2)}` } : { memo: w(serial++) }),
        loadMs: 0, proveMs: 0,
      };
    },
    leafOf: async (_pool: unknown, commitment: string) => ({ found: seen.has(commitment) }),
    proveCashOut: async (_pool: unknown, note: { commitment: string; amountWei: string }, to: string) => {
      if (dead) throw new Error('the app is gone');
      const nf = nullifiers.get(note.commitment)!;
      assert.equal(amounts.get(nf)!.toString(), note.amountWei);
      return { relay: { action: 'unshield', chainId: net.chainId, pool: net.pool, proof: '0xaabb', root: w(50), nullifier: nf, asset: token.address, amount: note.amountWei, to }, root: w(50), nullifier: nf, fee: { bps: 50, fee: '0', receives: note.amountWei }, loadMs: 0, proveMs: 0 };
    },
  } as unknown as SpendEngine;
  const logs: { args: { memo: Hex } }[] = [];
  const pending: (() => void)[] = [];
  const client = {
    getBlockNumber: async () => 100n,
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ number: blockNumber, hash: w(Number(blockNumber)) }),
    readContract: async (q: { functionName: string; args: Hex[] }) => q.functionName === 'isKnownRoot' || (q.functionName === 'spent' ? spent : seen).has(q.args[0]),
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
      const status = receipts.get(hash);
      if (status) return { blockNumber: 100n, status };
      const e = new Error('not found');
      e.name = 'TransactionReceiptNotFoundError';
      throw e;
    },
    waitForTransactionReceipt: async ({ hash }: { hash: Hex }) => {
      const status = receipts.get(hash);
      if (!status) throw new Error('pending');
      return { blockNumber: 100n, status };
    },
    getLogs: async () => logs,
  } as unknown as PublicClient;
  let posts = 0;
  let transfers = 0;
  const relay = {
    post: async (body: Record<string, unknown>) => {
      step();
      const hash = w(500_000 + ++posts);
      posted.push(body);
      if (body.action === 'transfer') {
        const nf = body.nullifier as string;
        const outs = body.commitments as string[];
        if (plans.refuse > 0) {
          plans.refuse--;
          throw new RelayError('Too many requests just now.', 'rate_limited');
        }
        if (spent.has(nf)) throw new RelayError('Already spent.', 'AlreadySpent');
        transfers++;
        if (plans.revert > 0) {
          plans.revert--;
          receipts.set(hash, 'reverted');
          return { hash };
        }
        const land = () => {
          if (spent.has(nf)) return;
          spent.add(nf);
          outs.forEach((c) => seen.add(c));
          receipts.set(hash, 'success');
        };
        if (plans.slow > 0) {
          plans.slow--;
          pending.push(land);
        } else land();
        if (plans.lose > 0) {
          plans.lose--;
          throw new Error('the answer was lost');
        }
      } else if (body.action === 'unshield') {
        const nf = body.nullifier as string;
        if (plans.refuseOut > 0 || plans.refuse > 0) {
          if (plans.refuseOut > 0) plans.refuseOut--;
          else plans.refuse--;
          throw new RelayError('Too many requests just now.', 'rate_limited');
        }
        if (spent.has(nf)) throw new RelayError('Already spent.', 'AlreadySpent');
        if (plans.revert > 0) {
          plans.revert--;
          receipts.set(hash, 'reverted');
          return { hash };
        }
        const land = () => {
          if (spent.has(nf)) return;
          spent.add(nf);
          assert.equal(body.to, PAYROLL_GAS_TO);
          treasury.push({ amount: BigInt(body.amount as string), nullifier: nf });
          receipts.set(hash, 'success');
        };
        if (plans.slow > 0) {
          plans.slow--;
          pending.push(land);
        } else land();
        if (plans.lose > 0) {
          plans.lose--;
          throw new Error('the answer was lost');
        }
      } else if (body.action === 'memo') {
        if (plans.noMemo) throw new Error('the board is away');
        logs.push({ args: { memo: body.memo as Hex } });
        messages.push(body.paymentCommitment as string);
        receipts.set(hash, 'success');
      } else throw new Error('unexpected relay action');
      step();
      return { hash, memoTicket: 'fixture' };
    },
  };
  // gloam.trade's price for the gas, and its receipt
  const price: { amount: string | null; most: number | null; off?: boolean; noPass?: string } = { amount: usd(2.13).toString(), most: null };
  const claims: string[] = [];
  const server: GasServer = {
    quote: async () => {
      if (dead) throw new Error('the app is gone');
      if (price.off) throw new RelayError('Could not reach the relay. Check your connection.', 'network');
      return { amount: price.amount, most: price.most };
    },
    claim: async (q) => {
      step();
      claims.push(q.secret);
      if (price.noPass) throw new RelayError('No.', price.noPass);
      const got = treasury.find((t) => t.amount.toString() === q.amount);
      if (!got) throw new RelayError('Not seen.', 'not_seen');
      return { tx: q.tx ?? w(1), token: 'receipt' };
    },
  };
  /** The stores as a freshly opened app builds them. */
  const open = () => {
    const runs = createPaymentRunStore(owner, notesKey, blobs);
    const notes = createNoteStore(owner, notesKey, blobs);
    const book = createPayrollBook(owner, payrollKey, blobs);
    const spend: SpendDeps = { store: notes, keys: recovery, backup, client, relay, sleep: async () => {} };
    return { runs, notes, book, spend };
  };
  const names = new Map<string, string>([['ada', ada.tag]]);
  let account: string | null = owner;
  const read = async (name: string) => (names.has(name) ? { name, tag: names.get(name)!, holder: owner, expires: 0 } : null);
  const deps = (more: Record<string, unknown> = {}) => {
    const a = open();
    return {
      owner, book: a.book, runs: a.runs, engine, client, read,
      currentAccount: () => account,
      notes: async () => availableNotes(a.runs, await a.notes.list()),
      spend: () => a.spend,
      lock: <T,>(job: () => Promise<T>) => withSpendLock(owner, job),
      spent: async (_n: unknown, list: PhoneNote[]) => new Set(list.filter((n) => spent.has(n.nullifier!)).map((n) => n.id)),
      sleep: async () => pending.splice(0).forEach((f) => f()),
      ...more,
    };
  };
  /** What the vault holds for each person. */
  const got = () => {
    const out: Record<string, bigint> = {};
    for (const [c, m] of made) if (seen.has(c)) out[m.to] = (out[m.to] ?? 0n) + m.amount;
    return out;
  };
  return {
    data, open, deps, got, plans, names, spent, seen, made, messages, engine, input, backup, recovery, read,
    pending, posted, treasury, price, claims, server,
    payKeyGone: () => {
      payKey = null;
    },
    switchTo: (a: string | null) => {
      account = a;
    },
    transfers: () => transfers,
    kill: (n: number) => {
      steps = 0;
      killAt = n;
    },
    steps: () => steps,
    revive: () => {
      dead = false;
      killAt = 0;
    },
    /** What this phone still has to spend, by the vault's word. */
    left: async () => (await open().notes.list()).filter((n) => n.status === 'open' && !n.id.startsWith('pay-') && !n.sweepPending && seen.has(n.commitment) && !spent.has(n.nullifier!)).reduce((s, n) => s + BigInt(n.amountWei), 0n),
    begin: async (people = TEAM, cost?: bigint) => {
      const a = open();
      await a.notes.add(start.map((v, i) => input(i + 1, v)));
      const p = draftPayroll({ people, tags: await resolvePeople(people, read), net, token, notes: await a.notes.list(), cost: cost?.toString() });
      await a.book.put(p);
      return p;
    },
  };
}
type World = ReturnType<typeof world>;
const state = (p: Payroll) => p.rows.map((r) => r.state).join(' ');

/** Everyone has exactly what they are owed, the rest is still here, and the link and the messages are where they should be. */
async function allPaidOnce(x: World, p: Payroll, why: string) {
  assert.equal(p.status, 'done', `${why}: ${p.status} ${p.why ?? ''}`);
  assert.equal(state(p), 'paid paid paid paid', why);
  assert.deepEqual(x.got(), OWED, `${why}: what the vault holds for each`);
  assert.equal(await x.left(), START.reduce((a, b) => a + b, 0n) - usd(5200), `${why}: what is left`);
  const a = x.open();
  const runs = await a.runs.list();
  assert.ok(runs.every((r) => r.settled || r.cancelled), `${why}: every entry is written down`);
  const link = (await a.notes.list()).filter((n) => n.link && x.seen.has(n.commitment));
  assert.equal(link.length, 1, `${why}: one claim link`);
  assert.ok(link[0].link!.startsWith('https://') && link[0].amountWei === usd(1100).toString(), `${why}: the link is kept with its payment`);
  for (const [c, m] of x.made) if (x.seen.has(c) && m.to !== 'link') assert.ok(x.messages.includes(c), `${why}: ${m.to.slice(0, 12)} was told`);
}

// ---------------------------------------------------------------- small rules

await test('amounts are read as typed, never guessed', () => {
  assert.equal(weiOf('1400', 6), 1_400_000_000n);
  assert.equal(weiOf('0.5', 6), 500_000n);
  assert.equal(weiOf('12.34', 18), 12_340_000_000_000_000_000n);
  for (const bad of ['', '0', '0.00', '-1', '1,400', '1e3', '1.1234567', 'abc', '.5']) assert.equal(weiOf(bad, 6), null, bad);
  assert.equal(weiOf('1.123', 2), null);
});
await test('a public wallet is refused, a claim link needs no address', () => {
  assert.match(payToProblem('0x76b7e410a227c888abd2bdc24ee32e094b0fd4d8')!, /public wallet/);
  assert.equal(payToProblem(''), null);
  assert.equal(payToProblem('@ada'), null);
  assert.equal(payToProblem(ben.tag), null);
  assert.ok(payToProblem(ben.tag.slice(0, -4)));
  assert.ok(personProblem({ name: ' ', to: '', amount: '5' }));
  assert.ok(personProblem({ name: 'Ada', to: '', amount: '0' }));
});
await test('the order: the list as it is, else links and the largest first, else who is stuck', () => {
  const asset = token.address;
  const note = (id: string, n: number) => ({ id, asset, amountWei: String(n) });
  const row = (id: string, n: number, link = false) => ({ id, amountWei: BigInt(n), link });
  assert.deepEqual(payOrder([row('a', 3), row('b', 2)], [note('1', 5)], asset), { ok: true, order: ['a', 'b'] });
  assert.deepEqual(payOrder([row('a', 3), row('b', 4)], [note('1', 5)], asset), { ok: false, shortWei: 2n });
  // 'a' first would take from the 6 the link needs whole.
  assert.deepEqual(payOrder([row('a', 5), row('l', 6, true)], [note('1', 6), note('2', 5)], asset), { ok: true, order: ['a', 'l'] });
  assert.deepEqual(payOrder([row('a', 4), row('l', 5, true)], [note('1', 5), note('2', 4)], asset), { ok: true, order: ['a', 'l'] });
  assert.deepEqual(payOrder([row('a', 2), row('l', 6, true)], [note('1', 6), note('2', 1), note('3', 1)], asset), { ok: true, order: ['l', 'a'] });
  assert.deepEqual(payOrder([row('l', 6, true)], [note('1', 3), note('2', 3)], asset), { ok: false, shortWei: 0n, row: 'l' });
});
await test('a payday that can’t be covered is said before anything is made', async () => {
  const x = world([usd(100)]);
  await assert.rejects(x.begin(), /5,?100(\.00)? USDC short on Base/);
  const y = world([usd(1000), usd(100)]);
  await assert.rejects(y.begin([TEAM[2]]), /too many small pieces to pay Cee/);
  await assert.rejects(y.begin([{ ...TEAM[0], to: '@nobody' }]), /Ada: No one has @nobody/);
});

// ---------------------------------------------------------------- a payday

let ops = 0;
await test('everyone is paid once, privately, and a claim link is kept', async () => {
  const x = world();
  const p = await x.begin();
  assert.equal((await x.open().book.read()).heads[0].status, 'paused');
  x.kill(0);
  const stages = new Set<string>();
  const out = await runPayroll(p.id, x.deps({ onChange: (_p: Payroll, now: { stage: string } | null) => now && stages.add(now.stage) }));
  ops = x.steps();
  await allPaidOnce(x, out, 'plain');
  assert.ok((await x.open().notes.list()).filter((n) => n.sent).every((n) => n.txHash), 'each with its transaction');
  assert.deepEqual([...stages].sort(), ['names', 'proof', 'sending']);
  assert.ok([...x.made.values()].some((m) => m.note === 'December'));
  const again = await runPayroll(p.id, x.deps());
  await allPaidOnce(x, again, 'started again when done');
  const kept = await x.open().notes.list();
  const moves = sentMoves(kept, {});
  assert.equal(moves.length, 4, 'four payments in Activity');
  assert.deepEqual(moves.filter((m) => m.who === 'Claim link').length, 1);
  const l = kept.find((n) => n.link)!;
  assert.ok(linkFromNote(l, 'USDC'), 'the link goes in the backup like any other');
  assert.equal(openPayments(await x.open().runs.list()).length, 0);
  assert.deepEqual(headOf(out), { id: p.id, createdAt: p.createdAt, symbol: 'USDC', decimals: 6, people: 4, paid: 4, totalWei: usd(5200).toString(), status: 'done' });
});

await test(`the app dies at each of its ${ops} writes and posts, and nobody is paid twice or missed`, async () => {
  let resumed = 0;
  let behind = 0;
  for (let at = 1; at <= ops; at++) {
    const x = world();
    const p = await x.begin();
    // It is for the 25th: ticked off once it is over, wherever the app died, and never before.
    await x.open().book.saveCalendar({ cadence: { kind: 'monthly', day: 25 }, startsOn: '2026-12-01', remind: true });
    await x.open().book.put({ ...p, covers: '2026-12-25' });
    x.kill(at);
    await runPayroll(p.id, x.deps()).catch(() => undefined);
    x.revive();
    // Opened again: the payday is found where it stood, and once it is over it never stands in the way of the next.
    const book = x.open().book;
    const found = await book.current();
    if (found) assert.equal(found.id, p.id);
    if (found && !finished(found.status)) assert.equal((await book.read()).calendar!.paidThrough, undefined, `killed at ${at}: still to pay`);
    else assert.equal((await book.get(p.id))!.status, 'done', `killed at ${at}: it isn't lost sight of`);
    if (found && finished(found.status)) behind++;
    if (!found || finished(found.status)) assert.equal(await book.current(), null, `killed at ${at}: a payday that is over is out of the way`);
    let out = await runPayroll(p.id, x.deps());
    for (let i = 0; i < 3 && out.status !== 'done'; i++) out = await runPayroll(p.id, x.deps());
    assert.equal(await book.current(), null, `killed at ${at}: nothing is unfinished at the end`);
    assert.equal((await book.read()).calendar!.paidThrough, '2026-12-25', `killed at ${at}: its day is ticked off`);
    if (x.messages.length < x.made.size) await runPayroll(p.id, x.deps());
    await allPaidOnce(x, out, `killed at ${at}`);
    resumed++;
  }
  assert.equal(resumed, ops);
  assert.ok(behind > 0, 'closed between the payday and the list that points at it, at least once');
});

await test('it dies twice, at every pair of moments apart', async () => {
  for (let at = 3; at <= ops; at += 5) {
    const x = world();
    const p = await x.begin();
    x.kill(at);
    await runPayroll(p.id, x.deps()).catch(() => undefined);
    x.revive();
    x.kill(7);
    await runPayroll(p.id, x.deps()).catch(() => undefined);
    x.revive();
    let out = await runPayroll(p.id, x.deps());
    for (let i = 0; i < 3 && out.status !== 'done'; i++) out = await runPayroll(p.id, x.deps());
    await runPayroll(p.id, x.deps());
    await allPaidOnce(x, out, `killed at ${at}, then again`);
  }
});

await test('answers lost, a slow network, a refusal and a revert are all settled without a second payment', async () => {
  for (const [what, set] of [
    ['lost', { lose: 3 }],
    ['refused once', { refuse: 1 }],
    ['reverted once', { revert: 1 }],
    ['slow', { slow: 2 }],
    ['slow and lost', { slow: 1, lose: 1 }],
  ] as const) {
    const x = world();
    const p = await x.begin();
    Object.assign(x.plans, set);
    let out = await runPayroll(p.id, x.deps());
    for (let i = 0; i < 3 && out.status !== 'done'; i++) out = await runPayroll(p.id, x.deps());
    await allPaidOnce(x, out, what);
  }
});

await test('a payment nobody can confirm pauses it, and holds everyone after', async () => {
  const x = world();
  const p = await x.begin();
  x.plans.slow = 1;
  const stuck = x.deps({ sleep: async () => {} });
  stuck.spend = () => ({ ...x.open().spend, sleep: async () => {} });
  const out = await runPayroll(p.id, stuck);
  // The first post is still on its way. The same payment goes again, and this time lands.
  assert.ok(out.status === 'done' || (out.status === 'paused' && /can only land once/.test(out.why!)));
  x.pending.splice(0).forEach((f) => f());
  const done = await runPayroll(p.id, x.deps());
  await allPaidOnce(x, done, 'confirmed later');
});

await test('a relay that keeps saying no pauses it with its words, and nothing is out', async () => {
  const x = world();
  const p = await x.begin();
  x.plans.refuse = 99;
  const out = await runPayroll(p.id, x.deps());
  assert.equal(out.status, 'paused');
  assert.match(out.why!, /Too many requests/);
  assert.deepEqual(x.got(), {});
  x.plans.refuse = 0;
  await allPaidOnce(x, await runPayroll(p.id, x.deps()), 'after the refusals');
});

await test('a balance spent on another device: the rest of that payment comes from what is left, never twice', async () => {
  const x = world([usd(2500), usd(1500), usd(1300), usd(1400)]);
  const p = await x.begin();
  // The journal holds a payment whose balance goes elsewhere before it is sent.
  let taken = false;
  const d = x.deps();
  const real = d.runs.create;
  d.runs.create = async (run) => {
    const saved = await real(run);
    if (!taken) {
      taken = true;
      x.spent.add(saved.parts[saved.parts.length - 1].input.nullifier);
    }
    return saved;
  };
  let out = await runPayroll(p.id, d);
  for (let i = 0; i < 2 && out.status !== 'done'; i++) out = await runPayroll(p.id, x.deps());
  assert.equal(out.status, 'done', out.why);
  assert.deepEqual(x.got(), OWED);
});

await test('half of a payment in parts landed: only the other half is paid again', async () => {
  const x = world([usd(1000), usd(900), usd(900), usd(50)]);
  const dee1 = [{ ...TEAM[3], amount: '1900' }];
  const p = await x.begin(dee1);
  const d = x.deps();
  const real = d.runs.create;
  let first = true;
  d.runs.create = async (run) => {
    const saved = await real(run);
    if (first) {
      first = false;
      assert.equal(saved.parts.length, 2);
      x.spent.add(saved.parts[1].input.nullifier);
    }
    return saved;
  };
  const out = await runPayroll(p.id, d);
  assert.equal(out.status, 'done', out.why);
  assert.deepEqual(x.got(), { [dee.tag]: usd(1900) });
  assert.equal(out.rows[0].doneWei, usd(1000).toString());
  assert.ok((await x.open().runs.list()).every((r) => r.settled));
});

await test('a message that doesn’t get through never holds up the pay, and goes later', async () => {
  const x = world();
  const p = await x.begin();
  x.plans.noMemo = true;
  const out = await runPayroll(p.id, x.deps());
  assert.equal(out.status, 'done');
  assert.deepEqual(x.got(), OWED);
  assert.equal((await untold(x.open().runs, p.id)).size, 3);
  assert.equal(openPayments(await x.open().runs.list()).length, 0, 'not in Send as well');
  x.plans.noMemo = false;
  const before = x.transfers();
  await allPaidOnce(x, await runPayroll(p.id, x.deps()), 'told later');
  assert.equal(x.transfers(), before);
  assert.equal((await untold(x.open().runs, p.id)).size, 0);
});

// ---------------------------------------------------------------- a second person

const { privateKeyToAccount, generatePrivateKey } = await import('viem/accounts');
const { approvalMessage, replyLink, readReply, runSummary, signDecision } = await import('../src/money/payrollApproval');
const { askApproval, runShape } = await import('../src/money/payroll');
const boss = privateKeyToAccount(generatePrivateKey());
/** What the approver's phone does with the payday as it is written down now. */
async function answer(x: World, id: string, decision: 'approve' | 'reject' = 'approve', now = Date.now()) {
  const book = x.open().book;
  const p = (await book.get(id))!;
  const m = approvalMessage({ run: runSummary(runShape(p, owner), p.approval!.salt), decision, reason: 'too much', approver: boss.address, now });
  const signed = await signDecision(m, async (message) => {
    const s = await boss.signMessage({ message });
    return { r: s.slice(2, 66), s: s.slice(66, 130) };
  });
  await book.put({ ...p, approval: { ...p.approval!, reply: readReply(replyLink(signed))! } });
}
const withRule = async (x: World, cost?: bigint) => {
  const p = await x.begin(TEAM, cost);
  const book = x.open().book;
  await book.saveApprovers(() => [{ kind: 'wallet', address: boss.address }]);
  await book.put(askApproval(p));
  return p;
};

await test('with an approver, nothing is made until they sign, and then everyone is paid once', async () => {
  const x = world();
  const p = await withRule(x);
  for (const why of [/needs an approval/, /needs an approval/]) {
    const out = await runPayroll(p.id, x.deps());
    assert.equal(out.status, 'paused');
    assert.match(out.why!, why);
    assert.equal(x.made.size, 0, 'not even a proof');
    assert.equal((await x.open().runs.list()).length, 0);
  }
  await answer(x, p.id, 'reject');
  assert.match((await runPayroll(p.id, x.deps())).why!, /Sent back by .*: too much/);
  assert.equal(x.made.size, 0);
  await answer(x, p.id);
  await allPaidOnce(x, await runPayroll(p.id, x.deps()), 'approved');
});

await test('an approval that runs out, or a rule that comes in, stops a payday partway; what is out is still settled', async () => {
  const x = world();
  const p = await withRule(x);
  await answer(x, p.id);
  const clock = Date.now();
  // It runs out while the second person is being paid: their payment is made and must land.
  let made = 0;
  const out = await runPayroll(p.id, x.deps({ now: () => (made++ < 2 ? clock : clock + 4 * 86_400_000) }));
  assert.equal(out.status, 'paused');
  assert.match(out.why!, /ran out/);
  assert.equal(out.rows.filter((r) => r.state === 'paid').length, 2);
  const book = x.open().book;
  await book.put(askApproval((await book.get(p.id))!));
  assert.match((await runPayroll(p.id, x.deps())).why!, /needs an approval/);
  await answer(x, p.id);
  await allPaidOnce(x, await runPayroll(p.id, x.deps()), 'approved again');

  const y = world();
  const q = await y.begin();
  let asked = 0;
  await runPayroll(q.id, y.deps({ shouldStop: () => ++asked > 1 }));
  await y.open().book.saveApprovers(() => [{ kind: 'wallet', address: boss.address }]);
  const held = await runPayroll(q.id, y.deps());
  assert.equal(held.rows.filter((r) => r.state === 'paid').length, 1, 'a rule set midway counts for the rest');
});

await test('a payment already made goes on being checked without asking anyone again', async () => {
  const x = world();
  const p = await withRule(x);
  await answer(x, p.id);
  x.plans.lose = 1;
  x.plans.slow = 1;
  // Its answer is lost and the approval has run out by the time it is looked at again: the same payment, not a new one.
  let asked = 0;
  const out = await runPayroll(p.id, x.deps({ now: () => (asked++ ? Date.now() + 9 * 86_400_000 : Date.now()) }));
  assert.match(out.why!, /ran out/);
  assert.equal(out.rows.filter((r) => r.state === 'paid').length, 1);
  assert.equal(x.got()[out.rows.find((r) => r.state === 'paid')!.tag ?? 'link'], BigInt(out.rows.find((r) => r.state === 'paid')!.amountWei));
});

await test('dropping the rule waits a day, and a change that is no change moves nothing', async () => {
  const x = world();
  const p = await withRule(x);
  const book = x.open().book;
  await book.saveApprovers(() => []);
  assert.match((await runPayroll(p.id, x.deps())).why!, /needs an approval/);
  const at = (await book.read()).policy!.pending!.at;
  await book.saveApprovers(() => null, Date.now() + 5000);
  assert.equal((await book.read()).policy!.pending!.at, at, 'the wait is not started again');
  await allPaidOnce(x, await runPayroll(p.id, x.deps({ now: () => at + 1 })), 'a day later');
});

// ---------------------------------------------------------------- names, stopping, leaving out

await test('a name that moved stops it before anyone is paid; leaving them out pays the rest', async () => {
  const x = world();
  const p = await x.begin();
  x.names.set('ada', other.tag);
  const out = await runPayroll(p.id, x.deps());
  assert.equal(out.status, 'paused');
  assert.match(out.why!, /@ada points to a different Gloam address/);
  assert.deepEqual(x.got(), {});
  const less = await leaveOut(p.id, p.rows[0].id, x.deps());
  assert.equal(less.status, 'paused');
  const done = await runPayroll(p.id, x.deps());
  assert.equal(state(done), 'left paid paid paid');
  assert.deepEqual(x.got(), { [ben.tag]: usd(900), [dee.tag]: usd(1800), link: usd(1100) });
});

await test('stopped after one person, carried on later, and never two at once', async () => {
  const x = world();
  const p = await x.begin();
  let asked = 0;
  const run = runPayroll(p.id, x.deps({ shouldStop: () => ++asked > 1 }));
  await assert.rejects(runPayroll(p.id, x.deps()), /already running/);
  await assert.rejects(leaveOut(p.id, 'rest', x.deps()), /running/);
  const out = await run;
  assert.equal(out.status, 'paused');
  assert.equal(out.why, undefined);
  assert.equal(out.rows.filter((r) => r.state === 'paid').length, 1);
  await allPaidOnce(x, await runPayroll(p.id, x.deps()), 'carried on');
});

await test('ended early: who was paid stays paid, nobody else ever is, and the balance is free again', async () => {
  const x = world();
  const p = await x.begin();
  let asked = 0;
  await runPayroll(p.id, x.deps({ shouldStop: () => ++asked > 2 }));
  const got = x.got();
  const out = await leaveOut(p.id, 'rest', x.deps());
  assert.equal(out.status, 'ended');
  assert.equal(headOf(out).people, 2);
  await runPayroll(p.id, x.deps());
  assert.deepEqual(x.got(), got);
  const d = x.deps();
  const free = (await d.notes()).filter((n) => n.status === 'open' && !n.id.startsWith('pay-') && !n.sweepPending && !x.spent.has(n.nullifier!));
  assert.equal(free.reduce((s, n) => s + BigInt(n.amountWei), 0n), await x.left());
});

await test('someone whose payment may still land can’t be left out until it is settled', async () => {
  const x = world();
  const p = await x.begin();
  // The phone dies right after the first payment is handed over.
  let at = 1;
  for (; at < ops; at++) {
    const y = world();
    const q = await y.begin();
    y.kill(at);
    await runPayroll(q.id, y.deps()).catch(() => undefined);
    y.revive();
    const run = (await y.open().runs.list())[0];
    if (run?.parts[0].state !== 'uncertain') continue;
    await assert.rejects(leaveOut(q.id, 'rest', y.deps()), /may still go through/);
    break;
  }
  assert.ok(at < ops);
  assert.ok(p.id);
});

await test('another account on the phone stops it at once', async () => {
  const x = world();
  const p = await x.begin();
  const out = await runPayroll(p.id, x.deps({ onChange: (_p: Payroll, now: { stage: string } | null) => now?.stage === 'proof' && x.switchTo('0x0000000000000000000000000000000000000002') }));
  assert.equal(out.status, 'paused');
  assert.deepEqual(x.got(), {});
  x.switchTo(owner);
  await allPaidOnce(x, await runPayroll(p.id, x.deps()), 'back on the account');
});

// ---------------------------------------------------------------- its gas

const COST = usd(2.13);
const LATER = () => Date.now() + 11 * 60_000;
/** Everyone is paid once and the cost went to Gloam once, with the receipt on every payment. */
async function allPaidWithCost(x: World, p: Payroll, why: string, cost = COST) {
  assert.equal(p.status, 'done', `${why}: ${p.status} ${p.why ?? ''}`);
  assert.deepEqual(x.got(), OWED, `${why}: what the vault holds for each`);
  assert.deepEqual(x.treasury.map((t) => t.amount), [cost], `${why}: the cost, once`);
  assert.equal(p.gas?.status, 'paid', why);
  assert.equal(p.gas?.amount, cost.toString(), why);
  assert.equal(await x.left(), START.reduce((a, b) => a + b, 0n) - usd(5200) - cost, `${why}: what is left`);
}
const finish = async (x: World, id: string, more: Record<string, unknown> = {}) => {
  let out = await runPayroll(id, x.deps({ gas: x.server, now: LATER, ...more }));
  for (let i = 0; i < 4 && out.status !== 'done'; i++) out = await runPayroll(id, x.deps({ gas: x.server, now: LATER, ...more }));
  return out;
};

let gasOps = 0;
await test('a payday pays its gas first, once, and every payment carries the receipt', async () => {
  const x = world();
  const p = await x.begin(TEAM, COST);
  assert.deepEqual(p.gas, { amount: COST.toString(), status: 'due' });
  x.kill(0);
  const stages: string[] = [];
  const out = await runPayroll(p.id, x.deps({ gas: x.server, onChange: (_p: Payroll, now: { stage: string } | null) => now && stages.at(-1) !== now.stage && stages.push(now.stage) }));
  gasOps = x.steps();
  await allPaidWithCost(x, out, 'plain');
  await allPaidOnceBut(x, out);
  assert.deepEqual(stages.slice(0, 3), ['names', 'cost', 'proof'], 'after the names, before anyone');
  const paid = x.posted.filter((b) => b.action === 'transfer');
  assert.equal(paid[0].gasPass, undefined, 'setting it aside has no receipt yet');
  assert.ok(paid.slice(1).every((b) => (b.gasPass as { token: string }).token === 'receipt'), 'each payment does');
  assert.ok(x.posted.filter((b) => b.action === 'memo').every((b) => !('gasPass' in b)));
  assert.equal(x.claims.length, 1);
  assert.equal(out.gas!.secret, undefined, 'the key is let go once it was counted');
  // One row in Activity for it, and a copy of the payday keeps the amount alone.
  const moves = sentMoves(await x.open().notes.list(), {});
  assert.deepEqual(moves.filter((m) => m.kind === 'cashout').map((m) => [m.who, m.usd]), [['To Gloam, for a payday', 2.13]]);
  const kept = (await x.open().book.kept())!.paydays![0];
  assert.deepEqual(kept.gas, { amount: COST.toString(), status: 'paid' });
  const again = await runPayroll(p.id, x.deps({ gas: x.server }));
  await allPaidWithCost(x, again, 'started again when done');
});
/** The cost is no one's pay: the head of the payday counts the people alone. */
async function allPaidOnceBut(_x: World, p: Payroll) {
  assert.deepEqual(headOf(p), { id: p.id, createdAt: p.createdAt, symbol: 'USDC', decimals: 6, people: 4, paid: 4, totalWei: usd(5200).toString(), status: 'done' });
}

await test(`with its gas, the app dies at each of its ${gasOps} writes and posts, and nothing is paid twice`, async () => {
  let waited = 0;
  for (let at = 1; at <= gasOps; at++) {
    const x = world();
    const p = await x.begin(TEAM, COST);
    x.kill(at);
    await runPayroll(p.id, x.deps({ gas: x.server })).catch(() => undefined);
    x.revive();
    // Opened again at once: it carries on, or says it is waiting for the one that may still land.
    const soon = await runPayroll(p.id, x.deps({ gas: x.server }));
    assert.ok(x.treasury.length <= 1, `killed at ${at}: once`);
    if (soon.status !== 'done') {
      assert.match(soon.why ?? '', /never paid twice|set aside|Carry on|unconfirmed|confirmed it yet/, `killed at ${at}`);
      waited++;
    }
    await allPaidWithCost(x, await finish(x, p.id), `killed at ${at}`);
  }
  assert.ok(waited > 0, 'one that might have gone out is waited for, at least once');
});

await test('it dies twice while the gas is being paid, at every pair of moments', async () => {
  for (let at = 2; at <= 16; at++)
    for (let then = 2; then <= 12; then += 2) {
      const x = world();
      const p = await x.begin(TEAM, COST);
      x.kill(at);
      await runPayroll(p.id, x.deps({ gas: x.server })).catch(() => undefined);
      x.revive();
      x.kill(then);
      await runPayroll(p.id, x.deps({ gas: x.server, now: LATER })).catch(() => undefined);
      x.revive();
      await allPaidWithCost(x, await finish(x, p.id, { now: () => Date.now() + 30 * 60_000 }), `killed at ${at}, then ${then}`);
    }
});

await test('the gas: answers lost, a slow network, refusals and reverts are settled without paying twice', async () => {
  for (const [what, set] of [
    ['lost', { lose: 2 }],
    ['lost once', { lose: 1 }],
    ['refused once', { refuse: 1 }],
    ['refused twice', { refuse: 2 }],
    ['reverted once', { revert: 1 }],
    ['reverted twice', { revert: 2 }],
    ['slow', { slow: 2 }],
    ['slow and lost', { slow: 2, lose: 2 }],
  ] as const) {
    const x = world();
    const p = await x.begin(TEAM, COST);
    Object.assign(x.plans, set);
    await runPayroll(p.id, x.deps({ gas: x.server }));
    assert.ok(x.treasury.length <= 1, what);
    await allPaidWithCost(x, await finish(x, p.id), what);
  }
});

await test('only a price that was shown is paid: a rise is said first, a small one is covered, less is less', async () => {
  const up = world();
  const p = await up.begin(TEAM, COST);
  up.price.amount = usd(3).toString();
  const said = await runPayroll(p.id, up.deps({ gas: up.server }));
  assert.equal(said.status, 'paused');
  assert.match(said.why!, /The network cost is 3(\.00)? USDC now\. Nothing was sent\./);
  assert.equal(up.posted.length, 0);
  await allPaidWithCost(up, await finish(up, p.id), 'the new price', usd(3));

  const near = world();
  const q = await near.begin(TEAM, COST);
  near.price.amount = usd(2.5).toString();
  await allPaidWithCost(near, await runPayroll(q.id, near.deps({ gas: near.server })), 'within the room', COST);

  const down = world();
  const r = await down.begin(TEAM, COST);
  down.price.amount = usd(1.5).toString();
  await allPaidWithCost(down, await runPayroll(r.id, down.deps({ gas: down.server })), 'less', usd(1.5));

  const none = world();
  const s = await none.begin(TEAM, COST);
  none.price.amount = null;
  const free = await runPayroll(s.id, none.deps({ gas: none.server }));
  assert.equal(free.status, 'done');
  assert.equal(free.gas, undefined);
  assert.equal(none.treasury.length, 0);
});

await test('nobody is charged for a payday the relay can’t finish, the balance can’t pay, or a price nobody could read', async () => {
  const few = world();
  const p = await few.begin(TEAM, COST);
  few.price.most = 3;
  assert.match((await runPayroll(p.id, few.deps({ gas: few.server }))).why!, /up to 3 people on Base right now/);
  few.price.most = 0;
  assert.match((await runPayroll(p.id, few.deps({ gas: few.server }))).why!, /low on gas on Base/);
  few.price.off = true;
  assert.match((await runPayroll(p.id, few.deps({ gas: few.server }))).why!, /Couldn’t read the network cost/);
  assert.equal(few.posted.length, 0);

  // Enough for everyone, and not for the cost as well: said before it is written down.
  const tight = world([usd(5200)]);
  await assert.rejects(tight.begin(TEAM, COST), /You are 2\.13 USDC short on Base, with the network cost\./);
  // The same, once the price moved after it was written down.
  const moved = world([usd(5203)]);
  const q = await moved.begin(TEAM, COST);
  moved.price.amount = usd(4).toString();
  await runPayroll(q.id, moved.deps({ gas: moved.server }));
  const out = await runPayroll(q.id, moved.deps({ gas: moved.server }));
  assert.match(out.why!, /You are 1(\.00)? USDC short on Base, with the network cost\./);
  assert.equal(moved.posted.length, 0);
});

await test('a payday that began before paydays paid their gas goes on as it was; one not begun says the cost first', async () => {
  const x = world();
  const p = await x.begin();
  let asked = 0;
  await runPayroll(p.id, x.deps({ shouldStop: () => ++asked > 1 }));
  const out = await runPayroll(p.id, x.deps({ gas: x.server }));
  await allPaidOnce(x, out, 'as it began');
  assert.equal(x.treasury.length, 0);

  const y = world();
  const q = await y.begin();
  const said = await runPayroll(q.id, y.deps({ gas: y.server }));
  assert.match(said.why!, /The network cost is 2\.13 USDC now\. Nothing was sent\./);
  await allPaidWithCost(y, await finish(y, q.id), 'after it was said');
});

await test('with an approver, the gas waits for their word too', async () => {
  const x = world();
  const p = await withRule(x, COST);
  assert.match((await runPayroll(p.id, x.deps({ gas: x.server }))).why!, /needs an approval|approve/i);
  assert.equal(x.posted.length, 0);
  await answer(x, p.id);
  await allPaidWithCost(x, await runPayroll(p.id, x.deps({ gas: x.server })), 'approved');
});

await test('a balance of exactly the cost goes whole, unless a proof of funds was made with it', async () => {
  const whole = world([usd(2500), usd(1500), usd(1300), COST]);
  const p = await whole.begin(TEAM, COST);
  const out = await runPayroll(p.id, whole.deps({ gas: whole.server }));
  assert.equal(out.status, 'done');
  assert.equal(whole.posted[0].action, 'unshield');
  assert.equal(whole.treasury.length, 1);

  const shown = world([usd(2500), usd(1500), usd(1300), COST]);
  const q = await shown.begin(TEAM, COST);
  await shown.open().notes.update('in-4', { fundsProofAt: 5 });
  assert.equal((await runPayroll(q.id, shown.deps({ gas: shown.server }))).status, 'done');
  assert.equal(shown.posted[0].action, 'transfer');
  assert.equal(shown.treasury.length, 1);
});

await test('what was set aside and then used elsewhere comes out of the balance again', async () => {
  const x = world();
  const p = await x.begin(TEAM, COST);
  // The cash out is refused, so the amount sits set aside.
  x.plans.refuseOut = 1;
  const held = await runPayroll(p.id, x.deps({ gas: x.server }));
  assert.equal(held.status, 'paused');
  assert.match(held.why!, /Too many requests/);
  const piece = (await x.open().notes.list()).find((n) => n.id === held.gas!.noteId)!;
  assert.equal(piece.amountWei, COST.toString());
  x.spent.add(piece.nullifier!);
  await x.open().notes.update(piece.id, { status: 'recovered' });
  const out = await finish(x, p.id);
  assert.equal(out.status, 'done');
  assert.deepEqual(x.got(), OWED);
  assert.equal(x.treasury.length, 1);
});

await test('an amount set aside at an older price that lands late is never paid in place of the new one', async () => {
  const x = world();
  const p = await x.begin(TEAM, COST);
  const still = { gas: x.server, sleep: async () => {} };
  // Handed over, its answer lost, and nothing shows it yet.
  Object.assign(x.plans, { slow: 1, lose: 1 });
  const first = await runPayroll(p.id, x.deps(still));
  assert.match(first.why!, /slow while the network cost was set aside/);
  assert.equal(first.gas!.aside!.tries.length, 1);
  x.price.amount = usd(3).toString();
  assert.match((await runPayroll(p.id, x.deps(still))).why!, /is 3(\.00)? USDC now/);
  // It lands while the new amount is being proven.
  const real = x.engine.proveSend;
  const engine = { ...x.engine, proveSend: async (...a: Parameters<typeof real>) => { const r = await real(...a); x.pending.splice(0).forEach((f) => f()); return r; } };
  const second = await runPayroll(p.id, x.deps({ ...still, engine }));
  assert.equal(second.status, 'paused');
  assert.equal(x.treasury.length, 0);
  await allPaidWithCost(x, await finish(x, p.id), 'the new price', usd(3));
});

await test('without the receipt the payments still go, and it is asked for again the next time', async () => {
  const x = world();
  const p = await x.begin(TEAM, COST);
  x.price.noPass = 'error';
  let asked = 0;
  const some = await runPayroll(p.id, x.deps({ gas: x.server, shouldStop: () => ++asked > 2 }));
  assert.equal(some.gas!.status, 'paid');
  assert.ok(some.gas!.secret && !some.gas!.pass);
  assert.equal(x.claims.length, 3);
  x.price.noPass = undefined;
  const before = x.posted.length;
  const out = await runPayroll(p.id, x.deps({ gas: x.server }));
  await allPaidWithCost(x, out, 'asked again');
  assert.ok(x.posted.slice(before).filter((b) => b.action === 'transfer').every((b) => b.gasPass));
  const y = world();
  const q = await y.begin(TEAM, COST);
  y.price.noPass = 'not_gas';
  await allPaidWithCost(y, await runPayroll(q.id, y.deps({ gas: y.server })), 'never given');
  assert.equal(y.claims.length, 1);
});

await test('another account opened while the gas is being paid stops it there', async () => {
  const x = world();
  const p = await x.begin(TEAM, COST);
  const real = x.engine.proveCashOut;
  const engine = { ...x.engine, proveCashOut: async (...a: Parameters<typeof real>) => { const r = await real(...a); x.switchTo('0x0000000000000000000000000000000000000002'); return r; } };
  const out = await runPayroll(p.id, x.deps({ gas: x.server, engine }));
  assert.match(out.why!, /active account changed/);
  assert.equal(x.treasury.length, 0);
  x.switchTo(owner);
  await allPaidWithCost(x, await finish(x, p.id), 'back again');
});

await test('the order leaves the cost out first, and says when nothing holds it', () => {
  const asset = token.address;
  const note = (id: string, n: number) => ({ id, asset, amountWei: String(n) });
  const row = (id: string, n: number, link = false) => ({ id, amountWei: BigInt(n), link });
  assert.deepEqual(payOrder([row('a', 3)], [note('1', 5)], asset, 2n), { ok: true, order: ['a'] });
  assert.deepEqual(payOrder([row('a', 4)], [note('1', 5)], asset, 2n), { ok: false, shortWei: 1n });
  assert.deepEqual(payOrder([row('a', 1)], [note('1', 2), note('2', 2)], asset, 3n), { ok: false, shortWei: 0n, row: null });
  // The smallest that covers it: the link still has the 6 whole.
  assert.deepEqual(payOrder([row('l', 6, true)], [note('1', 6), note('2', 2)], asset, 2n), { ok: true, order: ['l'] });
});

// ---------------------------------------------------------------- at rest

await test('what is stored says nothing without its key, and a lost key is never written over', async () => {
  const x = world();
  await x.begin();
  await x.open().book.saveTeam({ people: TEAM, chainId: 8453, symbol: 'USDC' });
  assert.deepEqual((await x.open().book.read()).team.people, TEAM);
  // Long enough that sealed bytes never spell one by chance ("Ada" turns up in base64 now and then).
  const words = ['"name":"Ada"', '"name":"Ben"', 'December', '"amount":"1400"', '"amountWei"', ben.tag.slice(0, 20)];
  const shows = (v: string) => words.find((word) => v.includes(word) || Buffer.from(v, 'base64').toString('latin1').includes(word));
  const open = JSON.stringify({ people: TEAM });
  assert.ok(shows(open) && shows(Buffer.from(open).toString('base64')), 'the check sees a list that is not sealed');
  assert.ok(x.data.size >= 2);
  for (const [k, v] of x.data) assert.equal(shows(v), undefined, `${k} shows it`);
  x.payKeyGone();
  await assert.rejects(x.open().book.read(), PayrollGone);
  await assert.rejects(x.open().book.saveTeam({ people: [] }), PayrollGone);
  await x.open().book.startOver();
  assert.deepEqual(await x.open().book.read(), { team: { people: [] }, heads: [], policy: null, books: null, calendar: null });
  await x.open().book.saveTeam({ people: [TEAM[0]] });
  assert.equal((await x.open().book.read()).team.people.length, 1);
  await x.open().book.startOver();
  assert.equal((await x.open().book.read()).team.people.length, 1, 'a list that opens is never thrown away');
});
await test('an entry with its own link, and only one of a payday, is let in the journal', async () => {
  const x = world();
  const p = await x.begin([TEAM[2]]);
  await runPayroll(p.id, x.deps());
  const run = (await x.open().runs.list())[0];
  assert.ok(run.link && run.payroll && run.parts.length === 1 && !unfinished(run));
  const { v: _v, revision: _r, cancelled: _c, settled: _s, stopped: _st, ...rest } = run;
  const part = { ...rest.parts[0], relay: { ...rest.parts[0].relay, proof: '0xaabb' as Hex } };
  const lone = { ...rest, id: 'f'.repeat(32), parts: [part] };
  await assert.rejects(x.open().runs.create({ ...lone, payroll: undefined }), /Invalid claim link payment/);
  await assert.rejects(x.open().runs.create({ ...lone, payroll: undefined, link: undefined }), /two to five parts/);
  await assert.rejects(x.open().runs.create({ ...lone, link: 'http://elsewhere.example/c#x' }), /Invalid claim link payment/);
  await assert.rejects(x.open().runs.create({ ...lone, link: undefined }), /encrypted memo/);
});

console.log(`payroll: ${count} checks passed, killed at ${ops} moments`);
