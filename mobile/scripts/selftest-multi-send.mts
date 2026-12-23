/** Synthetic adapters only. Every network request is forbidden; no signing or broadcasts. */
import assert from 'node:assert/strict';
import Module from 'node:module';
import type { PublicClient, Hex } from 'viem';
import { generateReceiveKey, encodeNotePackage } from '@gloamtrade/sdk';
import { MONEY_NETWORKS } from '../src/money/config';
import type { MultiSendPlan } from '../src/money/multiSend';
import { createPaymentRunStore } from '../src/money/paymentRuns';
import { createNoteStore, type BlobStore } from '../src/money/vault/notes';
import type { KeyStore } from '../src/money/vault/keyStore';
import { keysFromSecret } from '../src/money/recovery';
import { sealBackup, type BackupServer } from '../src/money/backupWrite';
import { readPackage } from '../src/money/incoming';
import { groupPaymentMoves } from '../src/money/paymentHistory';
import { sentMoves, movesFromNotes } from '../src/money/history';
import type { Move } from '../src/data/mock';
import type { PhoneNote } from '../src/money/vault/seal';
import type { SpendEngine, SpendDeps } from '../src/money/spend';

(Module as unknown as { _extensions: Record<string, (m: { exports: unknown }) => void> })._extensions['.png'] = m => { m.exports = 1; };
const { planPrivateSend, isMultiSend, savePayment, resumeSavedPayment, observePayment, openPayments, endSavedPayment } = await import('../src/money/multiSend');
const { RelayError, postMemo } = await import('../src/money/spend');
const { availableNotes, reservedRelay, scopedPaymentStore, withSpendLock } = await import('../src/money/spendReservations');
assert.equal(process.env.EXPO_PUBLIC_MONEY_SEND_LIVE, '1', 'Run with the synthetic-test send flags');
globalThis.fetch = async () => { throw new Error('A selftest tried to use the network'); };
const w = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex;
const owner = '0x0000000000000000000000000000000000000001';
const net = MONEY_NETWORKS.find(n => n.chainId === 8453)!;
const token = net.stables.find(t => t.symbol === 'USDC')!;
const recipient = await generateReceiveKey();
const input = (i: number, amount = 4): PhoneNote => ({ id: `input-${i}`, chainId: net.chainId, pool: net.pool, asset: token.address,
  amountWei: String(amount), commitment: w(i), nullifier: w(10 + i), secret: w(20 + i), createdAt: 1, status: 'open', source: 'local' });
let sequence = 100;
const parts: unknown[] = [];
const fakeEngine = { proveSend: async (_pool, _kind, note, opts) => {
  parts.push(opts?.part);
  const output = (amount: string) => ({ commitment: w(sequence++), nullifier: w(sequence++), secret: w(sequence++), amountWei: amount, asset: token.address });
  const payment = output(String(opts!.amountPayWei)); const change = output(String(BigInt(note.amountWei) - opts!.amountPayWei!));
  const nf = [input(1), input(2)].find(n => n.commitment === note.commitment)?.nullifier as Hex;
  return { relay: { action: 'transfer', chainId: net.chainId, pool: net.pool, proof: '0xaabb', root: w(50), nullifier: nf, commitments: [payment.commitment, change.commitment] },
    root: w(50), nullifier: nf, paymentCommitment: payment.commitment, payment, change, memo: w(sequence++), loadMs: 0, proveMs: 0 };
} } as SpendEngine;
const fakeClient = { call: async () => ({ data: '0x' }) } as unknown as PublicClient;
let names = 0;
const makePlan = () => planPrivateSend({ notes: [input(1), input(2, 3), { ...input(7, 100), chainId: 1 }, { ...input(8, 100), pool: owner }, { ...input(9, 100), asset: owner }],
  net, token, amountWei: 6n, to: '@alice', owner, engine: fakeEngine, client: fakeClient, spent: async () => new Set(),
  read: async name => { names++; return { name, tag: recipient.tag, holder: owner, expires: 0 }; } });
let tests = 0;
async function test(name: string, fn: () => Promise<void> | void) { await fn(); tests++; console.log(`ok ${name}`); }
let plan: MultiSendPlan;
await test('planner pins original notes, one recipient resolution and part metadata', async () => {
  const p = await makePlan(); assert.ok(isMultiSend(p)); plan = p;
  assert.equal(names, 1); assert.deepEqual(p.parts.map(x => [x.spends.id, x.amountWei]), [['input-1', 4n], ['input-2', 2n]]);
  assert.deepEqual(parts, [{ id: p.runId.slice(0, 8), index: 1, count: 2 }, { id: p.runId.slice(0, 8), index: 2, count: 2 }]);
  assert.equal(p.payee.label, '@alice');
});
await test('name and spent reads overlap, and the name stays pinned for a single payment', async () => {
  let started = false;
  let lookups = 0;
  const result = await planPrivateSend({ notes: [input(1)], net, token, amountWei: 2n, to: '@alice',
    owner, engine: fakeEngine, client: fakeClient,
    spent: async () => { await Promise.resolve(); assert.ok(started); return new Set(); },
    read: async name => { started = true; lookups++; return { name, tag: recipient.tag, holder: owner, expires: 0 }; } });
  assert.equal(lookups, 1);
  assert.equal(result.payee.tag, recipient.tag);
  assert.equal(result.payee.label, '@alice');
});

await test('the next proof overlaps simulation but never another proof, and a failed simulation stays failed', async () => {
  let proving = false;
  let made = 0;
  let calls = 0;
  let release!: () => void;
  const first = new Promise<void>(r => { release = r; });
  const deadline = setTimeout(() => assert.fail('second proof never started during simulation'), 5000);
  const engine: SpendEngine = { ...fakeEngine, proveSend: async (...args) => {
    assert.equal(proving, false);
    proving = true;
    if (++made === 2) {
      assert.equal(calls, 1);
      clearTimeout(deadline);
      release();
    }
    const proof = await fakeEngine.proveSend(...args);
    proving = false;
    return proof;
  } };
  const client = { call: async () => {
    if (++calls === 1) {
      await first;
      throw new Error('simulation refused');
    }
    return { data: '0x' };
  } } as unknown as PublicClient;
  const result = await planPrivateSend({ notes: [input(1), input(2, 3)], net, token, amountWei: 6n,
    to: recipient.tag, owner, engine, client, spent: async () => new Set() });
  assert.ok(isMultiSend(result));
  assert.equal(calls, 2);
  assert.deepEqual(result.parts.map(x => x.dryRun.ok), [false, true]);
  assert.equal(result.dryRun.ok, false);
});

await test('a reviewed payment needs both confirmation and simulation, including the final split part', async () => {
  for (const amountWei of [2n, 6n]) {
    const expected = amountWei === 2n ? 1 : 2;
    for (const outcome of ['ok', 'refused', 'cancelled']) {
      let calls = 0, approvals = 0;
      let answer!: () => void;
      const prompt = new Promise<void>(resolve => { answer = resolve; });
      const deadline = setTimeout(() => assert.fail('confirmation waited on the simulation'), 5000);
      const client = { call: async () => {
        if (++calls === expected) {
          await prompt;
          if (outcome === 'refused') throw Error('simulation refused');
        }
        return { data: '0x' };
      } } as unknown as PublicClient;
      const result = planPrivateSend({
        notes: [input(1), input(2, 3)], net, token, amountWei, to: recipient.tag,
        owner, engine: fakeEngine, client, spent: async () => new Set(),
        confirmPrepared: async prepared => {
          approvals++;
          assert.equal(calls, expected);
          assert.equal(prepared.length, expected);
          assert.equal(prepared.reduce((n, p) => n + p.amountWei, 0n), amountWei);
          answer();
          if (outcome === 'cancelled') throw Error('cancelled');
        },
      });
      try {
        if (outcome === 'cancelled') await assert.rejects(result, /cancelled/);
        else assert.equal((await result).dryRun.ok, outcome === 'ok');
        assert.equal(approvals, 1);
      } finally {
        clearTimeout(deadline);
      }
    }
  }
});

await test('a single covering note uses the ordinary send path', async () => {
  const p = await planPrivateSend({ notes: [input(1)], net, token, amountWei: 2n, to: recipient.tag, owner, engine: fakeEngine, client: fakeClient, spent: async () => new Set() });
  assert.equal(isMultiSend(p), false);
});
function world() {
  const data = new Map<string, string>();
  const blobs: BlobStore = { get: async k => data.get(k) ?? null, set: async (k, v) => { data.set(k, v); }, remove: async k => { data.delete(k); } };
  const keys: KeyStore = { get: async () => new Uint8Array(32).fill(7), set: async () => {}, clear: async () => {} };
  const store = createPaymentRunStore(owner, keys, blobs), notes = createNoteStore(owner, keys, blobs);
  const recovery = keysFromSecret(new Uint8Array(32).fill(8));
  let remote = { c: sealBackup(recovery, { v: 1, savedAt: 1, notes: [] }), n: 0, t: 1 };
  const backup: BackupServer = { get: async () => remote, put: async b => { remote = { c: b.c, n: b.n, t: 1 }; return { status: 200, data: { n: b.n, t: 1 } }; } };
  const seen = new Set<string>(), spent = new Set<string>();
  const posted: Record<string, unknown>[] = []; const logs: { args: { memo: Hex } }[] = [];
  const receipts = new Map<Hex, { blockNumber: bigint; status: 'success' | 'reverted' }>();
  let lost = false, failMemo = false, current: string | null = owner;
  const client = {
    getBlockNumber: async () => 100n,
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ number: blockNumber, hash: w(Number(blockNumber)) }),
    readContract: async (q: { functionName: string; args: Hex[]; blockNumber: bigint }) => { assert.equal(q.blockNumber, 100n); return (q.functionName === 'spent' ? spent : seen).has(q.args[0]); },
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => { if (!receipts.has(hash)) { const e = Error('not found'); e.name = 'TransactionReceiptNotFoundError'; throw e; } return receipts.get(hash); },
    waitForTransactionReceipt: async ({ hash }: { hash: Hex }) => { if (!receipts.has(hash)) throw Error('pending'); return receipts.get(hash); },
    getLogs: async () => logs,
  } as unknown as PublicClient;
  const deps: SpendDeps = { store: notes, keys: recovery, backup, client, relay: { post: async body => {
    posted.push(body); const hash = w(500 + posted.length);
    if (body.action === 'transfer') {
      spent.add(body.nullifier as string); (body.commitments as string[]).forEach(c => seen.add(c));
      receipts.set(hash, { blockNumber: 100n, status: 'success' });
      if (lost) { lost = false; throw Error('lost reply'); }
    } else if (body.action === 'memo') {
      if (failMemo) throw Error('memo unavailable');
      logs.push({ args: { memo: body.memo as Hex } }); receipts.set(hash, { blockNumber: 100n, status: 'success' });
    } else throw Error('unexpected relay action');
    return { hash, memoTicket: 'fixture' };
  } } };
  deps.sleep = async () => {};
  return { data, blobs, keys, store, notes, deps, seen, spent, posted, receipts, client, logs,
    current: () => current, switch: () => { current = null; }, lose: () => { lost = true; }, failMemo: (v: boolean) => { failMemo = v; } };
}
await test('adapter completes 4+3 → 6+1, finalizes once and records real outgoing parts', async () => {
  const x = world(); await savePayment(plan, x.store, x.deps);
  const view = await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  assert.equal(view.paidWei, '6'); assert.equal(view.landed, 2); assert.equal(view.memosPending, 0);
  assert.equal(x.posted.filter(p => p.action === 'transfer').length, 2);
  await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  assert.equal(x.posted.filter(p => p.action === 'transfer').length, 2);
  const notes = await x.notes.list(); assert.equal(notes.filter(n => n.sent).length, 2);
  assert.equal(sentMoves(notes, {}).length, 1); assert.equal(sentMoves(notes, {})[0].parts?.complete, true);
});
await test('interrupted settlement retries one encrypted write per part without repaying', async () => {
  const x = world(); await savePayment(plan, x.store, x.deps);
  const set = x.blobs.set;
  let writes = 0;
  x.blobs.set = async (key, value) => {
    if (key.startsWith('gloam.phone-notes.') && x.posted.at(-1)?.action === 'transfer') {
      if (++writes === 1) throw Error('storage full');
    }
    await set(key, value);
  };
  await assert.rejects(resumeSavedPayment(x.store, plan.runId, x.deps, x.current), /storage full/);
  assert.equal((await x.notes.list()).filter(n => n.sent).length, 0);
  const reopened = createPaymentRunStore(owner, x.keys, x.blobs);
  const result = await resumeSavedPayment(reopened, plan.runId, x.deps, x.current);
  assert.equal(result.landed, 2);
  assert.equal(writes, 3); // one interrupted attempt plus one write per landed part
  assert.equal(x.posted.filter(p => p.action === 'transfer').length, 2);
  assert.equal((await x.notes.list()).filter(n => n.sent).length, 2);
});
await test('lost transfer reply recovers exact outputs without another transfer', async () => {
  const x = world(); await savePayment(plan, x.store, x.deps); x.lose();
  await assert.rejects(resumeSavedPayment(x.store, plan.runId, x.deps, x.current), /lost reply/);
  const reopened = createPaymentRunStore(owner, x.keys, x.blobs);
  assert.equal((await reopened.list())[0].parts[0].state, 'uncertain');
  await resumeSavedPayment(reopened, plan.runId, x.deps, x.current);
  assert.equal(x.posted.filter(p => p.action === 'transfer').length, 2);
});
await test('memo failure stays visible and retry sends no additional payment', async () => {
  const x = world(); await savePayment(plan, x.store, x.deps); x.failMemo(true);
  const first = await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  assert.equal(first.landed, 2); assert.equal(first.memosPending, 2);
  x.failMemo(false); const final = await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  assert.equal(final.memosPending, 0); assert.equal(x.posted.filter(p => p.action === 'transfer').length, 2);
});
await test('saved memo hash is awaited after restart without reposting', async () => {
  const x = world(); await savePayment(plan, x.store, x.deps);
  // The network has neither message's receipt yet: the wait runs out, and asking again finds nothing.
  const isMemo = (hash: Hex) => x.posted[Number(BigInt(hash)) - 501]?.action === 'memo';
  x.deps.client = { ...x.client, waitForTransactionReceipt: async () => { throw Error('timeout'); },
    getTransactionReceipt: async (q: { hash: Hex }) => { if (isMemo(q.hash)) throw Error('not found'); return x.client.getTransactionReceipt(q); } } as unknown as PublicClient;
  const first = await resumeSavedPayment(x.store, plan.runId, x.deps, x.current); assert.equal(first.memosPending, 2);
  const posted = x.posted.length; x.deps.client = x.client;
  await resumeSavedPayment(x.store, plan.runId, x.deps, x.current); assert.equal(x.posted.length, posted);
});
await test('coherent observation requires both outputs, including zero change, and confirmed receipt for revert', async () => {
  const x = world(); await savePayment(plan, x.store, x.deps);
  const run = (await x.store.list())[0], p = run.parts[0];
  assert.equal(await observePayment(x.client, run, p), 'unspent');
  x.seen.add(p.payment.commitment); x.spent.add(p.input.nullifier);
  assert.equal(await observePayment(x.client, run, p), 'pending');
  x.seen.add(p.change.commitment); assert.equal(await observePayment(x.client, run, p), 'landed');
  x.seen.clear(); assert.equal(await observePayment(x.client, run, p), 'conflict');
  x.spent.clear(); p.hash = w(600);
  assert.equal(await observePayment(x.client, run, p), 'missing');
  x.receipts.set(p.hash, { blockNumber: 101n, status: 'reverted' }); assert.equal(await observePayment(x.client, run, p), 'pending');
  x.receipts.set(p.hash, { blockNumber: 100n, status: 'reverted' }); assert.equal(await observePayment(x.client, run, p), 'reverted');
  await assert.rejects(observePayment({ ...x.client, readContract: async () => { throw Error('RPC failed'); } } as unknown as PublicClient, run, p), /RPC failed/);
});
await test('all relay spend shapes respect reservations; missing note nullifiers still filter by commitment', async () => {
  const x = world(); await savePayment(plan, x.store, x.deps);
  assert.equal((await availableNotes(x.store, [{ ...input(1), nullifier: undefined }, input(2, 3)])).length, 0);
  const relay = reservedRelay(x.store, x.deps.relay!, x.current);
  for (const action of ['transfer', 'unshield', 'swap', 'nameClaim', 'move', 'refund']) {
    const body = { action, chainId: net.chainId, ...(action === 'transfer' || action === 'unshield' ? { nullifier: input(1).nullifier } : { spend: { nullifier: input(1).nullifier } }) };
    await assert.rejects(relay.post(body), /reserved/);
  }
  assert.equal(x.posted.length, 0);
  x.switch(); await assert.rejects(relay.post({ action: 'memo', chainId: net.chainId }), /account changed/);
  const scoped = scopedPaymentStore(x.store, x.current); await assert.rejects(scoped.list(), /account changed/);
});
await test('account lock prevents simultaneous old plan execution and new payment reservation', async () => {
  let release!: () => void; const first = withSpendLock(owner, () => new Promise<void>(r => { release = r; }));
  await assert.rejects(withSpendLock(owner, async () => {}), /Another payment/); release(); await first;
});
await test('SDK wire metadata decodes, malformed metadata does not', () => {
  const part = { id: 'a1b2c3d4', index: 1, count: 2 };
  const encoded = encodeNotePackage({ pool: net.pool, asset: token.address, amountWei: '4', secret: w(1), commitment: w(2), chainId: net.chainId, part });
  assert.deepEqual(readPackage(encoded)?.part, part);
  assert.equal(readPackage(JSON.stringify({ ...input(1), pt: 'a1b2c3d4.3.2' }))?.part, undefined);
});
await test('history groups valid parts, keeps missing parts partial and never completes duplicate indices', () => {
  const notes = [1, 2].map(i => ({ ...input(i), id: `imp-${i}`, part: { id: 'a1b2c3d4', index: i, count: 2 } }));
  const moves: Move[] = notes.map(n => ({ id: n.id, kind: 'in', who: 'Private payment', at: 1, usd: 4, coin: 'USDC' }));
  assert.equal(groupPaymentMoves(moves, notes)[0].parts?.complete, true);
  assert.equal(groupPaymentMoves(moves.slice(0, 1), notes)[0].parts?.complete, false);
  assert.equal(movesFromNotes(notes, {}).length, 1);
  const duplicate = [...notes, { ...notes[0], id: 'imp-3', commitment: w(3) }];
  const duplicateMoves = [...moves, { ...moves[0], id: 'imp-3' }];
  assert.ok(groupPaymentMoves(duplicateMoves, duplicate).every(m => !m.parts?.complete));
  for (const patch of [{ chainId: 1 }, { pool: owner }, { asset: owner }]) {
    assert.equal(groupPaymentMoves(moves, [notes[0], { ...notes[1], ...patch }]).length, 2);
  }
});
await test('confirmed memo revert retries only its notification', async () => {
  const x = world(); await savePayment(plan, x.store, x.deps);
  x.deps.client = { ...x.client, waitForTransactionReceipt: async ({ hash }: { hash: Hex }) => {
    if (hash === w(502)) { x.logs.length = 0; return { blockNumber: 100n, status: 'reverted' }; }
    return x.receipts.get(hash);
  } } as unknown as PublicClient;
  const first = await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  assert.equal(first.memosPending, 1);
  const final = await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  assert.equal(final.memosPending, 0);
  assert.equal(x.posted.filter(p => p.action === 'transfer').length, 2);
  assert.equal(x.posted.filter(p => p.action === 'memo').length, 3);
});
await test('lagging RPC after a lost memo reply cannot repost; history catches up without repaying', async () => {
  const x = world(); await savePayment(plan, x.store, x.deps);
  const post = x.deps.relay!.post;
  x.deps.relay!.post = async body => {
    const reply = await post(body);
    if (body.action === 'memo') throw Error('lost memo reply');
    return reply;
  };
  const first = await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  assert.equal(first.memosPending, 2);
  assert.ok((await x.store.list())[0].parts.every(p => p.memoFromBlock === '100' && !p.memoHash));
  const posted = x.posted.length;
  x.deps.client = { ...x.client, getBlockNumber: async () => 99n, getLogs: async () => { throw Error('Should not scan an inverted range'); } } as unknown as PublicClient;
  const stale = await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  assert.equal(stale.memosPending, 2); assert.equal(x.posted.length, posted);
  x.deps.client = x.client;
  const caughtUp = await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  assert.equal(caughtUp.memosPending, 0); assert.equal(x.posted.length, posted);
  assert.equal(x.posted.filter(p => p.action === 'transfer').length, 2);
});
await test('pruned memo history remains pending and does not resend money or notifications', async () => {
  const x = world(); await savePayment(plan, x.store, x.deps); x.failMemo(true);
  await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  const posted = x.posted.length;
  x.deps.client = { ...x.client, getLogs: async () => { throw Error('historical logs unavailable'); } } as unknown as PublicClient;
  x.failMemo(false);
  const unavailable = await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  assert.equal(unavailable.memosPending, 2); assert.equal(unavailable.paidWei, '6');
  assert.equal(x.posted.length, posted);
  x.deps.client = x.client;
  const recovered = await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  assert.equal(recovered.memosPending, 0);
  assert.equal(x.posted.filter(p => p.action === 'transfer').length, 2);
});
await test('long history shares a bounded budget across parts and resumes its encrypted checkpoints', async () => {
  const x = world(); await savePayment(plan, x.store, x.deps); x.failMemo(true);
  await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  const posted = x.posted.length; x.failMemo(false);
  let reads = 0;
  const ranges: { commitment: Hex; from: bigint; to: bigint }[] = [];
  x.deps.client = { ...x.client, getBlockNumber: async () => 20_000n,
    getLogs: async ({ fromBlock, toBlock, args }: { fromBlock: bigint; toBlock: bigint; args: { paymentCommitment: Hex } }) => {
      reads++; ranges.push({ commitment: args.paymentCommitment, from: fromBlock, to: toBlock });
      // Simulate the original lost messages already present deep in history.
      const p = plan.parts.find(p => p.proof.payment.commitment === args.paymentCommitment)!;
      return fromBlock <= 19_999n && toBlock >= 19_999n ? [{ args: { memo: p.proof.memo } }] : [];
    },
  } as unknown as PublicClient;
  let view;
  for (let attempt = 0; attempt < 8; attempt++) {
    reads = 0;
    view = await resumeSavedPayment(createPaymentRunStore(owner, x.keys, x.blobs), plan.runId, x.deps, x.current);
    assert.ok(reads <= 8, 'One resume must share eight ranges across all parts');
    assert.equal(x.posted.length, posted, 'Partial history must never post a replacement');
    if (!view.memosPending) break;
    assert.ok((await x.store.list())[0].parts.some(p => p.memoScan && BigInt(p.memoScan.block) > 100n));
  }
  assert.equal(view?.memosPending, 0); assert.equal(view?.paidWei, '6');
  for (const p of plan.parts) {
    const scanned = ranges.filter(r => r.commitment === p.proof.payment.commitment);
    assert.equal(scanned[0].from, 100n);
    for (let i = 1; i < scanned.length; i++) assert.ok(scanned[i].from === scanned[i - 1].to || scanned[i].from === scanned[i - 1].to + 1n);
  }
});
await test('a balance already spent elsewhere is never picked, for one part or several', async () => {
  const base = { net, token, to: recipient.tag, owner: owner as `0x${string}`, engine: fakeEngine, client: fakeClient };
  const spent = async () => new Set(['input-9']); const stale = { ...input(9, 50) };
  const one = await planPrivateSend({ ...base, notes: [stale, input(1)], amountWei: 3n, spent }); assert.ok(!isMultiSend(one)); assert.equal(one.spends.id, 'input-1');
  const two = await planPrivateSend({ ...base, notes: [stale, input(1), input(2, 3)], amountWei: 6n, spent }); assert.ok(isMultiSend(two));
  assert.deepEqual(two.parts.map(p => p.spends.id), ['input-1', 'input-2']);
  await assert.rejects(planPrivateSend({ ...base, notes: [stale, input(1)], amountWei: 6n, spent }), /Not enough private USDC on Base/);
  await assert.rejects(planPrivateSend({ ...base, notes: [1, 2, 3, 4, 5, 6].map(i => ({ ...input(i, 1_000_000), id: `s-${i}` })), amountWei: 6_000_000n, spent }), /up to 5 USDC/);
  await assert.rejects(planPrivateSend({ ...base, notes: [input(1)], amountWei: 0n, spent }), /above zero/);
});
await test('a balance paid out whole saves no empty change', async () => {
  const x = world(); await savePayment(plan, x.store, x.deps); await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  const change = (await x.notes.list()).filter(n => n.id.startsWith('chg-'));
  assert.deepEqual(change.map(n => [n.amountWei, n.sweepPending]), [['1', false]]);
});
await test('fresh posts skip history and an explicit lag retries early', async () => {
  const x = world();
  let scans = 0;
  x.deps.client = { ...x.client, getLogs: async () => { scans++; return []; } } as unknown as PublicClient;
  await savePayment(plan, x.store, x.deps);
  const view = await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  assert.equal(view.memosPending, 0);
  assert.equal(scans, 0);
  const waits: number[] = [];
  let attempts = 0;
  await postMemo({ post: async () => {
    if (++attempts < 5) throw new RelayError('not seen', 'not_seen');
    return { hash: w(123) };
  } }, { chainId: net.chainId, paymentCommitment: w(123), memo: '0xaa' }, async ms => { waits.push(ms); });
  assert.equal(waits[0], 250);
  assert.equal(waits.reduce((a,b) => a+b, 0), 12000);
});
await test('a node behind the receipt is asked again, not taken as an unsettled part', async () => {
  const x = world(); await savePayment(plan, x.store, x.deps); let behind = 0, slept = 0;
  const read = x.client.readContract as unknown as (q: { functionName: string; args: Hex[]; blockNumber: bigint }) => Promise<boolean>;
  // Each part's first two looks after its receipt come from a node that hasn't seen it.
  const looks = new Map<string, number>();
  x.deps.client = { ...x.client, readContract: async (q: { functionName: string; args: Hex[]; blockNumber: bigint }) => {
    const seen = await read(q); if (!seen) return false;
    const k = q.args[0], n = looks.get(k) ?? 0; looks.set(k, n + 1); if (n < 2) { behind++; return false; } return true;
  } } as unknown as PublicClient;
  x.deps.sleep = async () => { slept++; };
  const view = await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  assert.equal(view.landed, 2); assert.ok(behind > 0 && slept >= 2); assert.equal(x.posted.filter(p => p.action === 'transfer').length, 2);
});
await test('a relay refusal leaves the payment ready to finish or cancel; the whole proof is what gets posted', async () => {
  const x = world(); await savePayment(plan, x.store, x.deps); const post = x.deps.relay!.post;
  x.deps.relay = { post: async () => { throw new RelayError('Too many requests from this device. Wait a few minutes.', 'rate_limit'); } };
  await assert.rejects(resumeSavedPayment(x.store, plan.runId, x.deps, x.current), /Too many requests/);
  let [view] = openPayments(await x.store.list()); assert.ok(view.cancellable && !view.uncertain && !view.stoppable);
  assert.equal((await availableNotes(x.store, [input(1), input(2, 3)])).length, 0, 'still held while the payment is open');
  let n = 0; const seen: string[] = [];
  x.deps.relay = { post: async body => { if (body.action === 'transfer') { seen.push(String(body.proof)); if (++n === 2) throw new RelayError('Gas is high right now.', 'gas_high'); } return post(body); } };
  await assert.rejects(resumeSavedPayment(x.store, plan.runId, x.deps, x.current), /Gas is high/);
  assert.deepEqual(seen, ['0xaabb', '0xaabb']);
  [view] = openPayments(await x.store.list()); assert.ok(view.stoppable && !view.cancellable); assert.equal(view.landed, 1); assert.equal(view.paidWei, '4');
  assert.equal((await x.notes.list()).filter(n => n.id.startsWith('chg-') && n.sweepPending).length, 1);
  await endSavedPayment(x.store, plan.runId, 'stop', x.notes);
  // The change of the part that never went is gone; what the phone holds from the part that landed stays.
  assert.ok(!(await x.notes.list()).some(n => n.id.startsWith('chg-') && n.sweepPending));
  assert.equal((await x.notes.list()).filter(n => n.id.startsWith('pay-')).length, 1);
  assert.deepEqual(openPayments(await x.store.list()), []);
  assert.deepEqual((await availableNotes(x.store, [input(1), input(2, 3)])).map(n => n.id), ['input-2'], 'only the balance that never went is free');
  const relay = reservedRelay(x.store, { post: async () => ({ hash: w(900) }) }, x.current);
  await assert.rejects(relay.post({ action: 'transfer', chainId: net.chainId, nullifier: input(1).nullifier }), /reserved/);
  await relay.post({ action: 'transfer', chainId: net.chainId, nullifier: input(2).nullifier });
});
await test('a relay that may have sent it keeps the balance held, and resuming posts the same proof', async () => {
  const x = world(); await savePayment(plan, x.store, x.deps); const post = x.deps.relay!.post; const bodies: string[] = [];
  for (const code of ['maybe_sent', 'in_flight', 'network']) {
    x.deps.relay = { post: async body => { bodies.push(JSON.stringify(body)); throw new RelayError('It may still go through.', code); } };
    await assert.rejects(resumeSavedPayment(x.store, plan.runId, x.deps, x.current), /may still go/);
    const [view] = openPayments(await x.store.list()); assert.ok(view.uncertain && !view.cancellable && !view.stoppable, code);
  }
  x.deps.relay = { post: async body => { if (body.action === 'transfer') bodies.push(JSON.stringify(body)); return post(body); } };
  await resumeSavedPayment(x.store, plan.runId, x.deps, x.current);
  assert.equal(new Set(bodies.slice(0, 4)).size, 1); assert.equal(bodies.length, 5);
});
console.log(`multi-send: ${tests} integration scenarios passed; no network calls or transactions`);
