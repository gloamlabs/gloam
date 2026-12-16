import assert from 'node:assert/strict';
import { createPaymentRunStore, resumePaymentRun, type NewPaymentRun, type PaymentRunDeps, type PreparedPaymentPart } from '../src/money/paymentRuns';
import type { BlobStore } from '../src/money/vault/notes';
import type { KeyStore } from '../src/money/vault/keyStore';

const word = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as const;
const addr = (n: number) => `0x${n.toString(16).padStart(40, '0')}` as const;
const account = addr(1), pool = addr(2), asset = addr(3);
function input(id = 'a'.repeat(32)): NewPaymentRun {
  const parts: PreparedPaymentPart[] = [4, 3].map((amount, i) => {
    const payment = { secret: word(20 + i), commitment: word(30 + i), nullifier: word(40 + i), asset, amountWei: String(i ? 2 : 4) };
    const change = { secret: word(50 + i), commitment: word(60 + i), nullifier: word(70 + i), asset, amountWei: String(i ? 1 : 0) };
    return { input: { id: `note-${i}`, commitment: word(80 + i), nullifier: word(90 + i), amountWei: String(amount) },
      amountWei: payment.amountWei, payment, change, memo: '0xaabb',
      relay: { action: 'transfer', chainId: 84532, pool, root: word(100), proof: '0xaabb', nullifier: word(90 + i), commitments: [payment.commitment, change.commitment] } };
  });
  return { id, account, chainId: 84532, pool, asset, recipient: 'test receive tag', totalWei: '6', createdAt: 1, parts };
}
function world() {
  const data = new Map<string, string>();
  const keys: KeyStore = { get: async () => new Uint8Array(32).fill(7), set: async () => {}, clear: async () => {} };
  let failWrite = false; let writes = 0; let failAt = 0;
  const blobs: BlobStore = { get: async k => data.get(k) ?? null, set: async (k, v) => { writes++; if (failWrite || writes === failAt) throw Error('disk full'); data.set(k, v); }, remove: async k => { data.delete(k); } };
  const store = createPaymentRunStore(account, keys, blobs);
  const landed = new Set<string>(); const sent: string[] = []; const backed: string[] = []; const finalized: string[] = []; const memos: string[] = [];
  let current: string | null = account;
  const deps: PaymentRunDeps = {
    currentAccount: () => current,
    observe: async (_r, p) => landed.has(p.input.id) ? 'landed' : 'unspent',
    backUp: async (_r, p) => { backed.push(p.input.id); },
    submit: async (_r, p) => { assert.ok(backed.includes(p.input.id)); sent.push(p.input.id); landed.add(p.input.id); return { hash: word(sent.length), memoTicket: 'test ticket' }; },
    finalize: async (_r, p) => { finalized.push(p.input.id); },
    deliverMemo: async (_r, p) => { memos.push(p.input.id); },
  };
  return { data, keys, blobs, store, deps, landed, sent, backed, finalized, memos,
    failAt: (n: number) => { failAt = n; },
    switchAccount: (a: string | null) => { current = a; }, failWrite: (v: boolean) => { failWrite = v; } };
}
let checks = 0;
async function test(name: string, fn: () => Promise<void>) { await fn(); checks++; console.log(`ok ${name}`); }
await test('memo checkpoint persists, rejects invalid/backward progress and resets without changing payment state', async () => {
  const w = world(); let r = await w.store.create(input());
  await assert.rejects(w.store.change(r.id, r.revision, { kind: 'memo-scan', part: 0, block: '100', hash: word(100) }), /checkpoint/);
  r = await w.store.change(r.id, r.revision, { kind: 'landed', part: 0 });
  r = await w.store.change(r.id, r.revision, { kind: 'memo-start', part: 0, block: '10' });
  for (const [block, hash] of [['9', word(9)], ['-1', word(1)], ['20', '0x00']] as const) {
    await assert.rejects(w.store.change(r.id, r.revision, { kind: 'memo-scan', part: 0, block, hash }), /checkpoint/);
  }
  r = await w.store.change(r.id, r.revision, { kind: 'memo-scan', part: 0, block: '1009', hash: word(1009) });
  const reopened = createPaymentRunStore(account, w.keys, w.blobs);
  assert.deepEqual((await reopened.list())[0].parts[0].memoScan, { block: '1009', hash: word(1009) });
  await assert.rejects(reopened.change(r.id, r.revision, { kind: 'memo-scan', part: 0, block: '1008', hash: word(1008) }), /checkpoint/);
  r = await reopened.change(r.id, r.revision, { kind: 'memo-scan-reset', part: 0 });
  assert.equal(r.parts[0].memoScan, undefined); assert.equal(r.parts[0].memoFromBlock, '10');
  assert.equal(r.parts[0].state, 'landed'); assert.equal(r.parts[0].memoPending, true);
});
await test('encrypted account-bound state survives a fresh store', async () => {
  const w = world(); const r = await w.store.create(input());
  const blob = [...w.data.values()][0];
  assert.ok(!blob.includes('test receive tag') && !blob.includes(word(20)));
  assert.deepEqual(await createPaymentRunStore(account, w.keys, w.blobs).list(), [r]);
  const other = createPaymentRunStore(addr(8), w.keys, w.blobs);
  const otherSlot = `gloam.payment-runs.v1:${addr(8)}`; w.data.set(otherSlot, blob);
  await assert.rejects(other.list());
  const key = [...w.data.keys()][0]; w.data.set(key, blob.slice(0, -6) + 'AAAAAA');
  await assert.rejects(w.store.list());
});
await test('lost key is never silently replaced', async () => {
  const w = world(); await w.store.create(input());
  await assert.rejects(createPaymentRunStore(account, { ...w.keys, get: async () => null }, w.blobs).list(), /saved notes/);
});
await test('cross-instance reservation is atomic', async () => {
  const w = world(); const other = createPaymentRunStore(account, w.keys, w.blobs);
  const r = await Promise.allSettled([w.store.create(input()), other.create(input('b'.repeat(32)))]);
  assert.equal(r.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal((await w.store.list()).length, 1);
});
await test('duplicate inputs, wrong totals, vaults and outputs refuse before persistence', async () => {
  for (const corrupt of [
    (r: NewPaymentRun) => { r.parts[1] = r.parts[0]; },
    (r: NewPaymentRun) => { r.totalWei = '7'; },
    (r: NewPaymentRun) => { r.parts[0].relay.pool = addr(7); },
    (r: NewPaymentRun) => { r.parts[0].relay.nullifier = word(7); },
    (r: NewPaymentRun) => { r.parts[0].relay.commitments[0] = word(7); },
    (r: NewPaymentRun) => { r.parts[0].payment.asset = addr(7); },
    (r: NewPaymentRun) => { r.parts[1].change.amountWei = '2'; },
    (r: NewPaymentRun) => { r.account = addr(7); },
  ]) { const w = world(); const r = input(); corrupt(r); await assert.rejects(w.store.create(r)); assert.equal(w.data.size, 0); }
});
await test('complete run is idempotent and retains the exact inputs', async () => {
  const w = world(); const r = await w.store.create(input());
  const done = await resumePaymentRun(w.store, r.id, w.deps);
  assert.ok(done.parts.every(p => p.state === 'landed' && p.finalized && !p.memoPending));
  await resumePaymentRun(createPaymentRunStore(account, w.keys, w.blobs), r.id, w.deps);
  assert.deepEqual(w.sent, ['note-0', 'note-1']);
  assert.deepEqual(w.finalized, ['note-0', 'note-1']);
});
await test('backup or durable-write failure never reaches submission', async () => {
  for (const kind of ['backup', 'write']) {
    const w = world(); const r = await w.store.create(input());
    if (kind === 'backup') w.deps.backUp = async () => { throw Error('backup unavailable'); };
    else w.failWrite(true);
    await assert.rejects(resumePaymentRun(w.store, r.id, w.deps)); assert.equal(w.sent.length, 0);
  }
});
await test('lost reply waits, then reconciles late confirmation without a replacement', async () => {
  const w = world(); const r = await w.store.create(input()); const submit = w.deps.submit;
  w.deps.submit = async (_r, p) => { w.sent.push(p.input.id); throw Error('reply lost'); };
  await assert.rejects(resumePaymentRun(w.store, r.id, w.deps), /reply lost/);
  const reopened = createPaymentRunStore(account, w.keys, w.blobs);
  assert.equal((await reopened.list())[0].parts[0].state, 'uncertain');
  await assert.rejects(resumePaymentRun(reopened, r.id, w.deps), /awaiting confirmation/);
  assert.deepEqual(w.sent, ['note-0']);
  w.landed.add('note-0'); w.deps.submit = submit;
  await resumePaymentRun(reopened, r.id, w.deps);
  assert.deepEqual(w.sent, ['note-0', 'note-1']);
});
await test('crash after saving uncertain but before posting remains conservative', async () => {
  const w = world(); const r = await w.store.create(input());
  await w.store.change(r.id, r.revision, { kind: 'submit', part: 0 });
  await assert.rejects(resumePaymentRun(w.store, r.id, w.deps), /awaiting confirmation/);
  assert.equal(w.sent.length, 0);
});
await test('failed finalization or memo delivery resumes without paying again', async () => {
  for (const kind of ['finalize', 'memo']) {
    const w = world(); const r = await w.store.create(input()); const original = { ...w.deps };
    if (kind === 'finalize') w.deps.finalize = async () => { throw Error('storage unavailable'); };
    else w.deps.deliverMemo = async () => { throw Error('memo unavailable'); };
    await resumePaymentRun(w.store, r.id, w.deps).catch(() => undefined);
    const saved = (await w.store.list())[0]; assert.equal(saved.parts[0].state, 'landed'); assert.ok(saved.parts[0].memoPending);
    await resumePaymentRun(w.store, r.id, original);
    assert.deepEqual(w.sent, ['note-0', 'note-1']);
    assert.ok((await w.store.list())[0].parts.every(p => p.finalized && !p.memoPending));
  }
});
await test('account switch during backup prevents sending', async () => {
  const w = world(); const r = await w.store.create(input()); w.deps.backUp = async () => w.switchAccount(addr(9));
  await assert.rejects(resumePaymentRun(w.store, r.id, w.deps), /account changed/); assert.equal(w.sent.length, 0);
});
await test('RPC failure and spent-on-another-device stop remaining parts', async () => {
  for (const status of ['rpc', 'conflict']) {
    const w = world(); const r = await w.store.create(input());
    w.deps.observe = async () => { if (status === 'rpc') throw Error('RPC unavailable'); return 'conflict'; };
    await assert.rejects(resumePaymentRun(w.store, r.id, w.deps)); assert.equal(w.sent.length, 0);
    assert.equal((await w.store.list())[0].parts[0].state, status === 'rpc' ? 'ready' : 'conflict');
  }
});
await test('confirmed revert retains the original input for retry', async () => {
  const w = world(); let r = await w.store.create(input());
  r = await w.store.change(r.id, r.revision, { kind: 'submit', part: 0 });
  r = await w.store.change(r.id, r.revision, { kind: 'hash', part: 0, hash: word(5) });
  const observe = w.deps.observe; w.deps.observe = async () => 'reverted';
  await assert.rejects(resumePaymentRun(w.store, r.id, w.deps), /reverted/);
  assert.equal((await w.store.list())[0].parts[0].state, 'ready'); assert.equal(w.sent.length, 0);
  w.deps.observe = observe; await resumePaymentRun(w.store, r.id, w.deps);
  assert.deepEqual(w.sent, ['note-0', 'note-1']);
});
await test('duplicate concurrent resume never posts two copies', async () => {
  const w = world(); const r = await w.store.create(input());
  const outcomes = await Promise.allSettled([resumePaymentRun(w.store, r.id, w.deps), resumePaymentRun(w.store, r.id, w.deps)]);
  assert.equal(outcomes.filter(x => x.status === 'fulfilled').length, 1);
  assert.deepEqual(w.sent, ['note-0', 'note-1']);
});
await test('stale updates refuse; cancel releases only wholly unsent runs', async () => {
  const w = world(); const r = await w.store.create(input());
  await w.store.change(r.id, 0, { kind: 'cancel' });
  await assert.rejects(w.store.change(r.id, 0, { kind: 'submit', part: 0 }), /changed/);
  const second = await w.store.create(input('b'.repeat(32)));
  const pending = await w.store.change(second.id, 0, { kind: 'submit', part: 0 });
  await assert.rejects(w.store.change(second.id, pending.revision, { kind: 'cancel' }), /reconciled/);
});
await test('every durable write boundary resumes without duplicate payments', async () => {
  for (let boundary = 2; boundary <= 11; boundary++) {
    const w = world(); const r = await w.store.create(input()); w.failAt(boundary);
    await resumePaymentRun(w.store, r.id, w.deps).catch(() => undefined);
    w.failAt(0);
    await resumePaymentRun(createPaymentRunStore(account, w.keys, w.blobs), r.id, w.deps);
    assert.deepEqual(w.sent, ['note-0', 'note-1'], `write boundary ${boundary}`);
    assert.ok((await w.store.list())[0].parts.every(p => p.state === 'landed'));
  }
});
await test('queued creation captures the reviewed recipient and amounts immediately', async () => {
  const w = world(); const r = input(); const pending = w.store.create(r);
  r.recipient = 'different recipient'; r.parts[0].payment.secret = word(999);
  const saved = await pending;
  assert.equal(saved.recipient, 'test receive tag'); assert.equal(saved.parts[0].payment.secret, word(20));
});
await test('large PQ journals page ciphertext below Android row limits and survive failed page writes', async () => {
  const w = world(); const large = input();
  for (const p of large.parts) p.relay.proof = `0x${'ab'.repeat(180_000)}`;
  const run = await w.store.create(large);
  assert.ok([...w.data.values()].every(v => v.length <= 256 * 1024));
  assert.deepEqual(await createPaymentRunStore(account, w.keys, w.blobs).list(), [run]);
  const before = new Map(w.data);
  w.failWrite(true);
  await assert.rejects(w.store.change(run.id, run.revision, { kind: 'submit', part: 0 }), /disk full/);
  w.failWrite(false);
  assert.deepEqual(w.data, before);
  assert.deepEqual(await w.store.list(), [run]);
  await w.store.change(run.id, run.revision, { kind: 'submit', part: 0 });
  const current = await w.store.list(); assert.equal(current[0].parts[0].state, 'uncertain');
  assert.ok([...w.data.values()].every(v => v.length <= 256 * 1024));
});
await test('missing ciphertext page refuses instead of forgetting a reserved payment', async () => {
  const w = world(); const large = input(); large.parts[0].relay.proof = `0x${'ab'.repeat(180_000)}`;
  await w.store.create(large);
  const page = [...w.data.keys()].find(k => k.endsWith(':0'))!; w.data.delete(page);
  await assert.rejects(w.store.list(), /page is missing/);
});
await test('every paged-write boundary keeps the previous committed journal readable', async () => {
  for (let boundary = 1; boundary <= 5; boundary++) {
    const w = world(); const large = input();
    for (const p of large.parts) p.relay.proof = `0x${'ab'.repeat(180_000)}`;
    const run = await w.store.create(large);
    const writes = w.data.size;
    w.failAt(writes + boundary);
    await assert.rejects(w.store.change(run.id, 0, { kind: 'submit', part: 0 }), /disk full/);
    w.failAt(0);
    assert.deepEqual(await createPaymentRunStore(account, w.keys, w.blobs).list(), [run]);
  }
});
await test('storage error after manifest commit never deletes the newly committed pages', async () => {
  const w = world(); const large = input();
  for (const p of large.parts) p.relay.proof = `0x${'ab'.repeat(180_000)}`;
  await w.store.create(large);
  const slot = `gloam.payment-runs.v1:${account}`;
  const ambiguous: BlobStore = { ...w.blobs, set: async (k, v) => { await w.blobs.set(k, v); if (k === slot) throw Error('reply lost after save'); } };
  const other = createPaymentRunStore(account, w.keys, ambiguous);
  await assert.rejects(other.change(large.id, 0, { kind: 'submit', part: 0 }), /reply lost/);
  assert.equal((await w.store.list())[0].parts[0].state, 'uncertain');
});
console.log(`payment runs: ${checks} scenarios passed (no network calls or transactions)`);
