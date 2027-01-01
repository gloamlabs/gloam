/**
 * What happens when an answer is lost: the relay sent the payment and the phone
 * never heard, a connection that dies quietly, an app closed between a payment
 * and its message to the payee. The vault here is a stand-in that logs as the
 * real one does. Every other network request is forbidden; nothing is signed or sent.
 */
import assert from 'node:assert/strict';
import Module from 'node:module';
import { encodeAbiParameters, encodeEventTopics, parseAbi, type Hex, type PublicClient } from 'viem';
import { generateReceiveKey } from '@gloamtrade/sdk';
import { MONEY_NETWORKS } from '../src/money/config';
import { sealBackup, type BackupServer } from '../src/money/backupWrite';
import { sentMoves } from '../src/money/history';
import { MaybeSent, notConfirmed, receiptOf } from '../src/money/landing';
import { keysFromSecret } from '../src/money/recovery';
import { TookTooLong, timedFetch, withLimit } from '../src/money/timedFetch';
import { createNoteStore, type BlobStore } from '../src/money/vault/notes';
import type { KeyStore } from '../src/money/vault/keyStore';
import type { PhoneNote } from '../src/money/vault/seal';
import type { SendPlan, SpendDeps, SpendEngine } from '../src/money/spend';

(Module as unknown as { _extensions: Record<string, (m: { exports: unknown }) => void> })._extensions['.png'] = (m) => {
  m.exports = 1;
};
const { RelayError, executeCashOut, executeSend, finishSends, maybeSent, planCashOut, planSend } = await import('../src/money/spend');
const { reservedRelay } = await import('../src/money/spendReservations');
assert.equal(process.env.EXPO_PUBLIC_MONEY_SEND_LIVE, '1', 'Run with the synthetic-test send flags');

const noNetwork: typeof fetch = async (url) => {
  throw new Error(`A selftest tried to use the network: ${String(url)}`);
};
globalThis.fetch = noNetwork;

const w = (n: number) => `0x${n.toString(16).padStart(64, '0')}` as Hex;
const owner = '0x0000000000000000000000000000000000000001';
const wallet = '0x52908400098527886E0F7030069857D2E4169EE7';
const net = MONEY_NETWORKS.find((n) => n.chainId === 8453)!;
const usdc = net.stables.find((t) => t.symbol === 'USDC')!;
const EVENTS = parseAbi([
  'event Transferred(bytes32 indexed nullifier, bytes32[2] newCommitments)',
  'event Unshielded(bytes32 indexed nullifier, address indexed asset, address indexed to, uint256 amount)',
]);
const HEAD = net.deployBlock + 5_000_000n;
const payee = await generateReceiveKey();

let tests = 0;
async function test(name: string, fn: () => Promise<void>) {
  await fn();
  tests++;
  console.log(`ok ${name}`);
}

const input = (amount = 4): PhoneNote => ({ id: 'input', chainId: net.chainId, pool: net.pool, asset: usdc.address, amountWei: String(amount), commitment: w(1), nullifier: w(11), secret: w(21), createdAt: 1, status: 'open', source: 'local' });
let seq = 1000;
const engine = {
  cashOutCheck: async () => ({ problem: null }),
  proveSend: async (_pool: unknown, _kind: unknown, note: { amountWei: string }, opts?: { amountPayWei?: bigint }) => {
    const made = (amountWei: string) => ({ commitment: w(seq++), nullifier: w(seq++), secret: w(seq++), amountWei, asset: usdc.address });
    const payment = made(String(opts!.amountPayWei));
    const change = made(String(BigInt(note.amountWei) - opts!.amountPayWei!));
    return {
      relay: { action: 'transfer', chainId: net.chainId, pool: net.pool, proof: '0xaabb', root: w(50), nullifier: w(11), commitments: [payment.commitment, change.commitment] },
      root: w(50), nullifier: w(11), paymentCommitment: payment.commitment, payment, change, memo: w(seq++), loadMs: 0, proveMs: 0,
    };
  },
  proveCashOut: async (_pool: unknown, note: { amountWei: string }, to: string) => ({
    relay: { action: 'unshield', chainId: net.chainId, pool: net.pool, proof: '0xaabb', root: w(50), nullifier: w(11), asset: usdc.address, to, amount: note.amountWei },
    fee: { bps: 0, fee: '0', receives: note.amountWei }, loadMs: 0, proveMs: 0,
  }),
} as unknown as SpendEngine;

/** How the relay treats the next spend. `send`: whether it goes out. `answer`: what the phone hears. */
type Next = { send: 'now' | 'later' | 'never'; answer: 'ok' | Error; status?: 'success' | 'reverted' };

function world() {
  const data = new Map<string, string>();
  const blobs: BlobStore = { get: async (k) => data.get(k) ?? null, set: async (k, v) => void data.set(k, v), remove: async (k) => void data.delete(k) };
  const keyStore: KeyStore = { get: async () => new Uint8Array(32).fill(7), set: async () => {}, clear: async () => {} };
  const notes = createNoteStore(owner, keyStore, blobs);
  const keys = keysFromSecret(new Uint8Array(32).fill(8));
  let remote = { c: sealBackup(keys, { v: 1, savedAt: 1, notes: [] }), n: 0, t: 1 };
  const backup: BackupServer = { get: async () => remote, put: async (b) => { remote = { c: b.c, n: b.n, t: 1 }; return { status: 200, data: { n: b.n, t: 1 } }; } };
  const logs: Record<string, unknown>[] = [];
  const receipts = new Map<Hex, { status: 'success' | 'reverted' }>();
  const seen = new Set<string>();
  const board: { commitment: unknown; ticket: unknown }[] = [];
  const posts: string[] = [];
  let waiting: (() => void) | null = null;
  let tx = 9000;
  const log = (hash: Hex, topics: unknown, d: Hex) =>
    logs.push({ address: net.pool, topics, data: d, blockNumber: HEAD + 1n, blockHash: w(1), logIndex: logs.length, transactionIndex: 0, transactionHash: hash, removed: false });
  const spendLog = (hash: Hex, body: Record<string, unknown>) => {
    if (body.action === 'transfer') {
      const out = body.commitments as [Hex, Hex];
      log(hash, encodeEventTopics({ abi: EVENTS, eventName: 'Transferred', args: { nullifier: body.nullifier as Hex } }), encodeAbiParameters([{ type: 'bytes32[2]' }], [out]));
      out.forEach((c) => seen.add(c));
    } else log(hash, encodeEventTopics({ abi: EVENTS, eventName: 'Unshielded', args: { nullifier: body.nullifier as Hex, asset: usdc.address, to: body.to as Hex } }), encodeAbiParameters([{ type: 'uint256' }], [BigInt(body.amount as string)]));
  };
  const client = {
    getBlockNumber: async () => HEAD + 2n,
    getLogs: async () => logs,
    readContract: async (q: { functionName: string; args?: Hex[] }) => {
      if (q.functionName === 'isKnownRoot') return true;
      if (q.functionName === 'commitmentSeen') return seen.has(q.args![0]!);
      if (/fee/i.test(q.functionName)) return 0;
      throw new Error(`unexpected read ${q.functionName}`);
    },
    waitForTransactionReceipt: async ({ hash }: { hash: Hex }) => {
      const r = receipts.get(hash);
      if (!r) throw new Error('timed out');
      return r;
    },
    getTransactionReceipt: async ({ hash }: { hash: Hex }) => {
      const r = receipts.get(hash);
      if (!r) throw new Error('not found');
      return r;
    },
  } as unknown as PublicClient;
  const w0 = {
    next: { send: 'now', answer: 'ok' } as Next,
    memo: 'ok' as 'ok' | Error,
    notes, client, posts, board, logs, seen, spendLog,
    /** The spend held back goes through now. */
    land: () => { waiting?.(); waiting = null; },
    deps: {} as SpendDeps,
  };
  w0.deps = {
    store: notes, keys, backup, client, engine, sleep: async () => {},
    relay: {
      post: async (body) => {
        posts.push(String(body.action));
        if (body.action === 'memo') {
          if (w0.memo !== 'ok') throw w0.memo;
          board.push({ commitment: body.paymentCommitment, ticket: body.ticket });
          return { hash: w(tx++) };
        }
        const n = w0.next;
        const hash = w(tx++);
        const go = () => {
          receipts.set(hash, { status: n.status ?? 'success' });
          if (n.status !== 'reverted') spendLog(hash, body);
        };
        if (n.send === 'now') go();
        if (n.send === 'later') waiting = go;
        if (n.answer !== 'ok') throw n.answer;
        return { hash, memoTicket: 'ticket' };
      },
    },
  };
  return w0;
}
type World = ReturnType<typeof world>;

const plan = (x: World, amountWei = 3n): Promise<SendPlan> =>
  planSend({ notes: [input()], net, token: usdc, amountWei, to: payee.tag, owner, engine, client: x.client, spent: async () => new Set() });
const held = async (x: World) => {
  const all = await x.notes.list();
  return { all, sent: all.find((n) => n.sent), change: all.find((n) => n.id.startsWith('chg-')) };
};
const lost = () => new RelayError('Could not reach the relay. Check your connection.', 'network');

/* ------------------------------------------------------------ calls that always end */

await test('a connection that never answers, and an answer that never finishes, both end', async () => {
  globalThis.fetch = () => new Promise(() => {});
  await assert.rejects(timedFetch('https://gloam.test/a', {}, 30), TookTooLong);
  globalThis.fetch = async () => ({ ok: true, status: 200, json: () => new Promise(() => {}) }) as unknown as Response;
  await assert.rejects(timedFetch('https://gloam.test/b', {}, 30), TookTooLong);
  let told = false;
  await assert.rejects(withLimit(20, (signal) => new Promise((_, no) => signal.addEventListener('abort', () => { told = true; no(new Error('stopped')); }))), TookTooLong);
  assert.ok(told, 'the call is told to stop');
  globalThis.fetch = async () => new Response('<html>', { status: 502 });
  assert.deepEqual(await timedFetch('https://gloam.test/c'), { ok: false, status: 502, json: null });
  globalThis.fetch = noNetwork;
});

await test('a receipt the wait missed is asked for again; one that never comes is "not confirmed", never a failure', async () => {
  let asked = 0;
  const c = { waitForTransactionReceipt: async () => { throw new Error('timed out'); }, getTransactionReceipt: async () => { if (++asked < 3) throw new Error('not found'); return { status: 'success' }; } } as unknown as PublicClient;
  assert.equal((await receiptOf(c, w(1), { sleep: async () => {} })).status, 'success');
  const never = { ...c, getTransactionReceipt: async () => { throw new Error('not found'); } } as unknown as PublicClient;
  await assert.rejects(receiptOf(never, w(1), { sleep: async () => {} }), (e) => e instanceof MaybeSent && notConfirmed(e));
});

/* ------------------------------------------------------------ a private payment */

await test('a payment that goes well leaves nothing owed', async () => {
  const x = world();
  const p = await plan(x);
  await executeSend(p, x.deps);
  const { sent, change } = await held(x);
  assert.equal(sent?.sweepPending, false);
  assert.equal(sent?.memoOwed, undefined);
  assert.equal(change?.sweepPending, false);
  assert.deepEqual(x.board, [{ commitment: p.proof.paymentCommitment, ticket: 'ticket' }]);
  assert.deepEqual(x.posts, ['transfer', 'memo']);
});

await test('the message is on the phone before the payment goes', async () => {
  const x = world();
  const p = await plan(x);
  const post = x.deps.relay!.post;
  let before: PhoneNote | undefined;
  x.deps.relay = { post: async (b) => { if (b.action === 'transfer') before = (await held(x)).sent; return post(b); } };
  await executeSend(p, x.deps);
  assert.equal(before?.memoOwed?.memo, p.proof.memo);
  assert.equal(before?.sweepPending, true);
});

await test('a lost answer for a payment that landed: found in the vault, finished, and sent once', async () => {
  const x = world();
  const p = await plan(x);
  x.next = { send: 'now', answer: lost() };
  const done = await executeSend(p, x.deps);
  assert.equal(done.hash, x.logs[0]!.transactionHash);
  assert.equal(x.board.length, 1);
  assert.deepEqual(x.posts, ['transfer', 'memo']);
  assert.equal((await held(x)).sent?.memoOwed, undefined);
});

await test('a lost answer that lands later: "not confirmed", nothing lost, and the message goes once it lands', async () => {
  const x = world();
  const p = await plan(x);
  x.next = { send: 'later', answer: lost() };
  await assert.rejects(executeSend(p, x.deps), (e) => notConfirmed(e));
  const mid = await held(x);
  assert.equal(mid.sent?.memoOwed?.memo, p.proof.memo);
  assert.ok(mid.change?.sweepPending, 'the change is kept, out of the balance');
  assert.equal(await finishSends(x.deps), 0, 'nothing to finish while the vault shows nothing');
  assert.equal(x.board.length, 0, 'and no message for a payment that may never land');
  x.land();
  assert.equal(await finishSends(x.deps), 1);
  assert.deepEqual(x.board, [{ commitment: p.proof.paymentCommitment, ticket: undefined }]);
  const end = await held(x);
  assert.equal(end.sent?.sweepPending, false);
  assert.equal(end.sent?.memoOwed, undefined);
  assert.equal(await finishSends(x.deps), 0, 'done once');
  assert.equal(x.posts.filter((a) => a === 'transfer').length, 1, 'the money is never sent again');
});

await test('the app closing after the payment landed: the next open tells the payee', async () => {
  const x = world();
  const p = await plan(x);
  const post = x.deps.relay!.post;
  // The app stops for good at the message: that call never ends.
  x.deps.relay = { post: (b) => (b.action === 'memo' ? new Promise(() => {}) : post(b)) };
  void executeSend(p, x.deps);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await held(x)).sent?.memoOwed?.ticket, 'ticket');
  assert.equal(await finishSends({ ...x.deps, relay: { post } }), 1);
  assert.deepEqual(x.board, [{ commitment: p.proof.paymentCommitment, ticket: 'ticket' }]);
});

await test('a refusal takes back everything the try kept', async () => {
  const x = world();
  x.next = { send: 'never', answer: new RelayError('That proof is not valid.', 'bad_proof') };
  await assert.rejects(executeSend(await plan(x), x.deps), /not valid/);
  assert.equal((await held(x)).all.length, 0);
});

await test('a balance another payment took is not mistaken for this one landing', async () => {
  const x = world();
  x.spendLog(w(77), { action: 'transfer', nullifier: w(11), commitments: [w(501), w(502)] });
  x.next = { send: 'never', answer: lost() };
  await assert.rejects(executeSend(await plan(x), x.deps), /already spent, so nothing was sent/);
  assert.equal((await held(x)).all.length, 0);
  assert.equal(x.board.length, 0);
});

await test('"already spent" from a second copy of the same payment counts as sent', async () => {
  const x = world();
  const p = await plan(x);
  x.next = { send: 'now', answer: new RelayError('Already spent.', 'AlreadySpent') };
  await executeSend(p, x.deps);
  assert.equal(x.board.length, 1);
});

await test('a payment the network reverted leaves history, and no message goes', async () => {
  const x = world();
  x.next = { send: 'now', answer: 'ok', status: 'reverted' };
  await assert.rejects(executeSend(await plan(x), x.deps), /reverted/);
  assert.equal((await held(x)).sent?.sendFailed, true);
  assert.equal(sentMoves((await held(x)).all, {}).length, 0);
  assert.equal(await finishSends(x.deps), 0);
  assert.equal(x.board.length, 0);
});

await test('a message the board would not take waits its turn, longer each time, and the payment still counts as sent', async () => {
  const x = world();
  await (async () => { x.memo = new RelayError('Busy', 'rate_limited'); await executeSend(await plan(x), x.deps); })();
  assert.equal((await held(x)).sent?.sweepPending, false);
  let at = 1_000_000;
  const now = () => at;
  const memos = () => x.posts.filter((a) => a === 'memo').length;
  const first = memos();
  assert.equal(await finishSends({ ...x.deps, now }), 0);
  assert.equal(memos(), first + 1);
  await finishSends({ ...x.deps, now });
  assert.equal(memos(), first + 1, 'not again right away');
  at += 61_000;
  await finishSends({ ...x.deps, now });
  assert.equal(memos(), first + 2);
  at += 61_000;
  await finishSends({ ...x.deps, now });
  assert.equal(memos(), first + 2, 'the second wait is longer');
  at += 61_000;
  x.memo = new RelayError('Already there', 'memo_sent');
  assert.equal(await finishSends({ ...x.deps, now }), 1, 'a message the board already has is done');
  assert.equal((await held(x)).sent?.memoOwed, undefined);
});

await test('a payment that never shows in two weeks is let go', async () => {
  const x = world();
  x.next = { send: 'never', answer: lost() };
  await assert.rejects(executeSend(await plan(x), x.deps), (e) => notConfirmed(e));
  await finishSends(x.deps);
  assert.ok((await held(x)).sent);
  await finishSends({ ...x.deps, now: () => Date.now() + 15 * 24 * 3_600_000 });
  assert.equal((await held(x)).sent, undefined);
});

/* ------------------------------------------------------------ a cash out */

await test('a cash out whose answer was lost is found by its balance and its address', async () => {
  globalThis.fetch = async (url) => {
    assert.match(String(url), /\/api\/screen$/);
    return Response.json({ allowed: true });
  };
  const cashOut = (x: World) => planCashOut({ notes: [input()], net, token: usdc, amountWei: 4n, to: wallet, owner, engine, client: x.client, spent: async () => new Set() });
  const x = world();
  x.next = { send: 'now', answer: lost() };
  await executeCashOut(await cashOut(x), owner, x.deps);
  assert.deepEqual(x.posts, ['unshield']);
  assert.equal((await held(x)).sent?.txHash, x.logs[0]!.transactionHash);

  const y = world();
  y.next = { send: 'never', answer: lost() };
  await assert.rejects(executeCashOut(await cashOut(y), owner, y.deps), (e) => notConfirmed(e));
  assert.equal((await held(y)).sent, undefined, 'never shown as sent');

  const z = world();
  z.spendLog(w(78), { action: 'unshield', nullifier: w(11), to: owner, amount: '4' });
  z.next = { send: 'never', answer: lost() };
  await assert.rejects(executeCashOut(await cashOut(z), owner, z.deps), /already spent, so nothing was sent/);
  globalThis.fetch = noNetwork;
});

/* ------------------------------------------------------------ what counts as "maybe" */

await test('stops made on the phone are refusals, not lost answers', async () => {
  const runs = { account: owner, list: async () => [] } as never;
  const gone = reservedRelay(runs, { post: async () => assert.fail('must not post') }, () => null);
  await assert.rejects(gone.post({ action: 'transfer', chainId: net.chainId, nullifier: w(11) }), (e) => !maybeSent(e) && /account changed/.test((e as Error).message));
  for (const code of ['maybe_sent', 'rpc', 'network', 'internal', 'in_flight']) assert.ok(maybeSent(new RelayError('x', code)), code);
  for (const code of ['refused', 'bad_proof', 'relay_off', 'reserved']) assert.ok(!maybeSent(new RelayError('x', code)), code);
});

await test('history says a payment is on its way, then that it is not confirmed, then nothing until it lands', async () => {
  const at = 1_800_000_000_000;
  const note = { id: `pay-${at}`, chainId: net.chainId, pool: net.pool, asset: usdc.address, amountWei: '3000000', commitment: w(5), createdAt: at, status: 'recovered', sent: { kind: 'out', to: '@ada' }, sweepPending: true } as unknown as PhoneNote;
  const shown = (ms: number, patch: Partial<PhoneNote> = {}) => sentMoves([{ ...note, ...patch }], {}, at + ms)[0];
  assert.equal(shown(5_000)?.eta, 'Sending');
  assert.equal(shown(5 * 60_000)?.eta, 'Not confirmed yet');
  assert.equal(shown(2 * 3_600_000), undefined);
  assert.equal(shown(2 * 3_600_000, { sweepPending: false })?.state, undefined);
  assert.ok(shown(2 * 3_600_000, { sweepPending: false }));
});

console.log(`selftest-lost-answer: ${tests} tests passed`);
process.exit(0);
