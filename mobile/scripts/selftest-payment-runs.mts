import assert from 'node:assert/strict';
import { createPaymentRunStore, holdsInput, resumePaymentRun, unfinished, type NewPaymentRun, type PaymentRunDeps, type PreparedPaymentPart } from '../src/money/paymentRuns';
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
  const slot = `gloam.payment-runs.v1:${account}`; const blob = w.data.get(slot)!;
  assert.ok(![...w.data.values()].some(v => v.includes('test receive tag')));
  assert.ok(!blob.includes('test receive tag') && !blob.includes(word(20)));
  assert.deepEqual(await createPaymentRunStore(account, w.keys, w.blobs).list(), [r]);
  const other = createPaymentRunStore(addr(8), w.keys, w.blobs);
  const otherSlot = `gloam.payment-runs.v1:${addr(8)}`; w.data.set(otherSlot, blob);
  await assert.rejects(other.list());
  w.data.set(slot, blob.slice(0, -6) + 'AAAAAA');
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
await test('proof and backup overlap but neither alone authorizes a send', async () => {
  const w = world(); const r = await w.store.create(input());
  let opening = false;
  const read = w.store.proofOf;
  w.store.proofOf = async (run, index) => {
    opening = true;
    return read(run, index);
  };
  w.deps.backUp = async () => {
    await Promise.resolve();
    assert.equal(opening, true);
    assert.equal(w.sent.length, 0);
    throw Error('backup stopped');
  };
  await assert.rejects(resumePaymentRun(w.store, r.id, w.deps), /backup stopped/);
  assert.equal(w.sent.length, 0);
  assert.equal((await w.store.list())[0].parts[0].state, 'ready');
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
  const observe = w.deps.observe; w.deps.observe = async (run, p) => { const o = await observe(run, p); return o === 'unspent' && w.sent.includes(p.input.id) ? 'pending' : o; };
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
await test('crash after saving uncertain but before posting sends that same proof on resume, and only once', async () => {
  const w = world(); const fixture = input(); fixture.parts[0].relay.proof = '0xc0de'; const r = await w.store.create(fixture);
  await w.store.change(r.id, r.revision, { kind: 'submit', part: 0 });
  const proofs: string[] = []; const submit = w.deps.submit;
  w.backed.push('note-0'); // backed up before the crash
  w.deps.submit = async (run, p) => { proofs.push(p.relay.proof); return submit(run, p); };
  await resumePaymentRun(w.store, r.id, w.deps);
  assert.deepEqual(w.sent, ['note-0', 'note-1']); assert.equal(proofs[0], '0xc0de');
  assert.deepEqual(w.backed, ['note-0', 'note-1'], 'nothing new was made for the part already prepared');
});
await test('a lost reply that never reached the network posts the identical proof again', async () => {
  for (const seen of ['unspent', 'missing'] as const) {
    const w = world(); const r = await w.store.create(input()); const bodies: string[] = []; let lose = true;
    const submit = w.deps.submit, observe = w.deps.observe;
    w.deps.submit = async (run, p) => { bodies.push(JSON.stringify(p.relay)); if (lose) { lose = false; throw Error('reply lost'); } return submit(run, p); };
    w.deps.observe = async (run, p) => { const o = await observe(run, p); return o === 'unspent' && p.state === 'uncertain' ? seen : o; };
    w.deps.refused = () => false;
    await assert.rejects(resumePaymentRun(w.store, r.id, w.deps), /reply lost/);
    await resumePaymentRun(w.store, r.id, w.deps);
    assert.equal(bodies.length, 3); assert.equal(bodies[0], bodies[1]); assert.notEqual(bodies[1], bodies[2]);
    assert.ok((await w.store.list())[0].parts.every(p => p.state === 'landed'));
  }
});
await test('a plain refusal of the only post frees the part; one after a lost reply never does', async () => {
  const w = world(); const r = await w.store.create(input()); let answer = 'refused';
  const submit = w.deps.submit; w.deps.refused = e => e instanceof Error && e.message === 'refused';
  w.deps.submit = async () => { throw Error(answer); };
  await assert.rejects(resumePaymentRun(w.store, r.id, w.deps), /refused/);
  let saved = (await w.store.list())[0]; assert.equal(saved.parts[0].state, 'ready'); assert.equal(saved.parts[0].attempted, false);
  answer = 'reply lost'; await assert.rejects(resumePaymentRun(w.store, r.id, w.deps), /reply lost/);
  answer = 'refused'; await assert.rejects(resumePaymentRun(w.store, r.id, w.deps), /refused/);
  saved = (await w.store.list())[0]; assert.equal(saved.parts[0].state, 'uncertain', 'the first copy may still land');
  await assert.rejects(w.store.change(r.id, saved.revision, { kind: 'stop' }), /still being checked/);
  assert.ok(saved.parts.every(p => holdsInput(saved, p)));
  w.deps.submit = submit; await resumePaymentRun(w.store, r.id, w.deps);
  assert.deepEqual(w.sent, ['note-0', 'note-1']);
});
await test('stopping partway frees only what never went, and is never sent later', async () => {
  const w = world(); const r = await w.store.create({ ...input(), createdAt: Date.now() }); const submit = w.deps.submit;
  w.deps.refused = () => true; w.deps.submit = async (run, p) => { if (p.input.id === 'note-1') throw Error('busy'); return submit(run, p); };
  await assert.rejects(resumePaymentRun(w.store, r.id, w.deps), /busy/);
  let saved = (await w.store.list())[0];
  await assert.rejects(w.store.change(r.id, saved.revision, { kind: 'cancel' }), /reconciled/);
  saved = await w.store.change(r.id, saved.revision, { kind: 'stop' });
  assert.equal(unfinished(saved), false);
  assert.deepEqual(saved.parts.map(p => holdsInput(saved, p)), [true, false]);
  w.deps.submit = submit; await resumePaymentRun(w.store, r.id, w.deps); assert.deepEqual(w.sent, ['note-0']);
  await assert.rejects(w.store.change(r.id, saved.revision, { kind: 'submit', part: 1 }), /stopped/);
  // The balance let go can pay again; the one that was spent can't.
  const next = input('b'.repeat(32)); await assert.rejects(w.store.create(next), /already reserved/);
  const again = { ...next, totalWei: '5', parts: [{ ...next.parts[1] }, { ...next.parts[0], amountWei: '3', input: { ...next.parts[0].input, commitment: word(180), nullifier: word(190), amountWei: '3' } }] };
  again.parts[1].payment = { ...again.parts[1].payment, commitment: word(130), amountWei: '3' }; again.parts[1].change = { ...again.parts[1].change, commitment: word(160) };
  again.parts[1].relay = { ...again.parts[1].relay, nullifier: word(190), commitments: [word(130), word(160)] };
  await w.store.create(again); assert.equal((await w.store.list()).length, 2);
});
await test('a part spent on another device no longer traps the other balances', async () => {
  const w = world(); const r = await w.store.create(input()); const observe = w.deps.observe;
  w.deps.observe = async (run, p) => p.input.id === 'note-0' ? 'conflict' : observe(run, p);
  await assert.rejects(resumePaymentRun(w.store, r.id, w.deps), /spent elsewhere/);
  const saved = (await w.store.list())[0]; assert.ok(unfinished(saved)); assert.ok(holdsInput(saved, saved.parts[1]));
  const stopped = await w.store.change(r.id, saved.revision, { kind: 'stop' });
  assert.equal(unfinished(stopped), false); assert.ok(!stopped.parts.some(p => holdsInput(stopped, p)));
  assert.deepEqual(w.sent, []);
});
await test('a stopped payment still tells the payee about the part that landed', async () => {
  const w = world(); const r = await w.store.create(input()); const deliver = w.deps.deliverMemo, submit = w.deps.submit;
  w.deps.deliverMemo = async () => { throw Error('memo unavailable'); }; w.deps.refused = () => true;
  w.deps.submit = async (run, p) => { if (p.input.id === 'note-1') throw Error('busy'); return submit(run, p); };
  await assert.rejects(resumePaymentRun(w.store, r.id, w.deps), /busy/);
  const stopped = await w.store.change(r.id, (await w.store.list())[0].revision, { kind: 'stop' });
  assert.equal(unfinished(stopped), true);
  w.deps.deliverMemo = deliver; const done = await resumePaymentRun(w.store, r.id, w.deps);
  assert.equal(unfinished(done), false); assert.deepEqual(w.memos, ['note-0']); assert.deepEqual(w.sent, ['note-0']);
});
await test('proofs are written once, sealed to their part, and gone when the part lands', async () => {
  const w = world(); const big = input(); for (const [i, p] of big.parts.entries()) p.relay.proof = `0x${(i ? 'cd' : 'ab').repeat(400_000)}`;
  const r = await w.store.create(big);
  const proofKeys = () => [...w.data.keys()].filter(k => k.includes(':proof:'));
  assert.ok(proofKeys().length >= 4 && [...w.data.values()].every(v => v.length <= 256 * 1024));
  const journal = w.data.get(`gloam.payment-runs.v1:${account}`)!; assert.ok(journal.length < 16_000, `journal is ${journal.length}`);
  assert.equal((await w.store.list())[0].parts[0].relay.proof, '0x');
  assert.equal(await w.store.proofOf(r, 0), big.parts[0].relay.proof); assert.equal(await w.store.proofOf(r, 1), big.parts[1].relay.proof);
  // Swapped pages don't open: each is bound to its payment and part.
  const swapped = new Map(w.data); for (const k of proofKeys().filter(k => k.includes(':0:'))) { const other = k.replace(':0:', ':1:'); w.data.set(k, swapped.get(other)!); }
  await assert.rejects(w.store.proofOf(r, 0)); for (const [k, v] of swapped) w.data.set(k, v);
  const posted: number[] = []; const submit = w.deps.submit; w.deps.submit = async (run, p) => { posted.push(p.relay.proof.length); return submit(run, p); };
  await resumePaymentRun(w.store, r.id, w.deps);
  assert.deepEqual(posted, [800_002, 800_002]); assert.deepEqual(proofKeys(), []);
});
await test('a missing proof stops before anything is marked sent, and can be cancelled', async () => {
  const w = world(); const r = await w.store.create(input());
  for (const k of [...w.data.keys()].filter(k => k.includes(':proof:'))) w.data.delete(k);
  await assert.rejects(resumePaymentRun(w.store, r.id, w.deps), /proof is missing/);
  const saved = (await w.store.list())[0]; assert.equal(saved.parts[0].state, 'ready'); assert.deepEqual(w.sent, []);
  assert.equal((await w.store.change(r.id, saved.revision, { kind: 'cancel' })).cancelled, true);
});
await test('a payment that could not be saved leaves no proof behind', async () => {
  for (let boundary = 1; boundary <= 3; boundary++) {
    const w = world(); w.failAt(boundary); await assert.rejects(w.store.create(input()), /disk full/);
    assert.equal(w.data.size, 0, `boundary ${boundary}`); w.failAt(0); await w.store.create(input());
  }
});
await test('finished payments leave the journal later; unfinished and recent ones stay', async () => {
  const w = world(); const old = await w.store.create(input()); await resumePaymentRun(w.store, old.id, w.deps);
  const shift = (r: NewPaymentRun, by: number): NewPaymentRun => ({ ...r, parts: r.parts.map(p => {
    const up = (h: string) => word(Number(BigInt(h)) + by); const payment = { ...p.payment, commitment: up(p.payment.commitment) }, change = { ...p.change, commitment: up(p.change.commitment) };
    return { ...p, payment, change, input: { ...p.input, commitment: up(p.input.commitment), nullifier: up(p.input.nullifier) },
      relay: { ...p.relay, nullifier: up(p.relay.nullifier), commitments: [payment.commitment, change.commitment] as [`0x${string}`, `0x${string}`] } }; }) });
  await w.store.create({ ...shift(input('b'.repeat(32)), 1000), createdAt: 2 }); // not finished
  assert.deepEqual((await w.store.list()).map(r => r.id[0]), ['b']);
  await w.store.create({ ...shift(input('c'.repeat(32)), 2000), createdAt: Date.now() });
  await w.store.change('c'.repeat(32), 0, { kind: 'cancel' });
  await w.store.create({ ...shift(input('d'.repeat(32)), 3000), createdAt: Date.now() });
  assert.deepEqual((await w.store.list()).map(r => r.id[0]), ['b', 'c', 'd']);
  const lab = createPaymentRunStore(account, w.keys, w.blobs, 'device-testnet'); assert.deepEqual(await lab.list(), []);
});
await test('progress is told as parts land, and a broken listener changes nothing', async () => {
  const w = world(); const r = await w.store.create(input()); const seen: string[] = [];
  w.deps.progress = (n, of) => { seen.push(`${n}/${of}`); throw Error('screen is gone'); };
  await resumePaymentRun(w.store, r.id, w.deps); assert.deepEqual(seen, ['0/2', '1/2', '2/2']);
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
  for (let boundary = 4; boundary <= 13; boundary++) { // create itself writes two proofs and the journal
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
  for (const p of large.parts) p.memo = `0x${'ab'.repeat(180_000)}`;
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
  const w = world(); const large = input(); large.parts[0].memo = `0x${'ab'.repeat(180_000)}`;
  await w.store.create(large);
  const page = [...w.data.keys()].find(k => k.endsWith(':0') && !k.includes(':proof:'))!; w.data.delete(page);
  await assert.rejects(w.store.list(), /page is missing/);
});
await test('every paged-write boundary keeps the previous committed journal readable', async () => {
  for (let boundary = 1; boundary <= 5; boundary++) {
    const w = world(); const large = input();
    for (const p of large.parts) p.memo = `0x${'ab'.repeat(180_000)}`;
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
  for (const p of large.parts) p.memo = `0x${'ab'.repeat(180_000)}`;
  await w.store.create(large);
  const slot = `gloam.payment-runs.v1:${account}`;
  const ambiguous: BlobStore = { ...w.blobs, set: async (k, v) => { await w.blobs.set(k, v); if (k === slot) throw Error('reply lost after save'); } };
  const other = createPaymentRunStore(account, w.keys, ambiguous);
  await assert.rejects(other.change(large.id, 0, { kind: 'submit', part: 0 }), /reply lost/);
  assert.equal((await w.store.list())[0].parts[0].state, 'uncertain');
});
console.log(`payment runs: ${checks} scenarios passed (no network calls or transactions)`);
