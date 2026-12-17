import assert from 'node:assert/strict';
import type { PublicClient, Hex } from 'viem';
import { scanMemoHistory } from '../src/money/memoHistory';
import type { MemoChange, PaymentPartState } from '../src/money/paymentRuns';

globalThis.fetch = async () => { throw Error('Network forbidden in fixture'); };
const hash = (n: bigint) => `0x${n.toString(16).padStart(64, '0')}` as Hex;
const base = { board: '0x0000000000000000000000000000000000000001' as Hex, commitment: hash(2n), memo: '0xaabb' as Hex, from: 10n, tip: 5010n };
function world() {
  let checkpoint: PaymentPartState['memoScan'];
  const changes: MemoChange[] = [], ranges: [bigint, bigint][] = [];
  const client = {
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ number: blockNumber, hash: hash(blockNumber) }),
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => { ranges.push([fromBlock, toBlock]); return []; },
  } as unknown as PublicClient;
  const save = async (e: MemoChange) => {
    changes.push(e);
    if (e.kind === 'memo-scan') checkpoint = { block: e.block, hash: e.hash };
    if (e.kind === 'memo-scan-reset') checkpoint = undefined;
  };
  return { client, changes, ranges, save, checkpoint: () => checkpoint };
}
let tests = 0;
async function test(name: string, f: () => Promise<void>) { await f(); tests++; console.log(`ok ${name}`); }
await test('bounded scans resume with one overlapping block and no skipped ranges', async () => {
  const w = world();
  const resume = () => scanMemoHistory(w.client, { ...base, checkpoint: w.checkpoint() }, { remaining: 2 }, () => {}, w.save);
  await assert.rejects(resume(), /More private-message history/);
  assert.equal(w.checkpoint()?.block, '2009');
  await assert.rejects(resume(), /More private-message history/);
  assert.equal(w.checkpoint()?.block, '4008');
  assert.equal(await resume(), false);
  assert.deepEqual(w.ranges, [[10n, 1009n], [1010n, 2009n], [2009n, 3008n], [3009n, 4008n], [4008n, 5007n], [5008n, 5010n]]);
});
await test('exact memo found after restart; unrelated and removed logs do not complete delivery', async () => {
  const w = world();
  await w.save({ kind: 'memo-scan', block: '1009', hash: hash(1009n) });
  let reads = 0;
  const client = { ...w.client, getLogs: async () => {
    reads++;
    return reads === 1 ? [{ args: { memo: '0xdead' } }, { removed: true, args: { memo: base.memo } }] : [{ args: { memo: '0xAABB' } }];
  } } as unknown as PublicClient;
  assert.equal(await scanMemoHistory(client, { ...base, checkpoint: w.checkpoint() }, { remaining: 2 }, () => {}, w.save), true);
  assert.equal(reads, 2); assert.equal(w.checkpoint()?.block, '2008');
});
await test('changed checkpoint hash restarts from the original saved block', async () => {
  const w = world(); await w.save({ kind: 'memo-scan', block: '2009', hash: hash(99999n) });
  const client = { ...w.client, getLogs: async (q: { fromBlock: bigint }) => {
    assert.equal(q.fromBlock, 10n); return [{ args: { memo: base.memo } }];
  } } as unknown as PublicClient;
  assert.equal(await scanMemoHistory(client, { ...base, checkpoint: w.checkpoint() }, { remaining: 1 }, () => {}, w.save), true);
  assert.equal(w.checkpoint(), undefined); assert.equal(w.changes.at(-1)?.kind, 'memo-scan-reset');
});
await test('reorg during a chunk discards progress and does not accept even matching logs', async () => {
  const w = world(); let reads = 0;
  const client = { ...w.client,
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ number: blockNumber, hash: hash(BigInt(++reads)) }),
    getLogs: async () => [{ args: { memo: base.memo } }],
  } as unknown as PublicClient;
  await assert.rejects(scanMemoHistory(client, base, { remaining: 2 }, () => {}, w.save), /history changed/);
  assert.deepEqual(w.changes, [{ kind: 'memo-scan-reset' }]);
});
await test('prefix changing during a later chunk cannot be covered by a new checkpoint', async () => {
  const w = world(); await w.save({ kind: 'memo-scan', block: '1009', hash: hash(1009n) });
  let oldReads = 0;
  const client = { ...w.client, getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ number: blockNumber,
    hash: hash(blockNumber === 1009n && ++oldReads > 1 ? 99999n : blockNumber) }) } as unknown as PublicClient;
  await assert.rejects(scanMemoHistory(client, { ...base, checkpoint: w.checkpoint() }, { remaining: 1 }, () => {}, w.save), /history changed/);
  assert.equal(w.checkpoint(), undefined);
});
await test('unavailable blocks/logs and missing block hashes preserve pending progress', async () => {
  for (const failure of ['block', 'logs', 'hash']) {
    const w = world(); await w.save({ kind: 'memo-scan', block: '1009', hash: hash(1009n) });
    const client = { ...w.client,
      ...(failure === 'block' ? { getBlock: async () => { throw Error('pruned block'); } } : {}),
      ...(failure === 'logs' ? { getLogs: async () => { throw Error('pruned logs'); } } : {}),
      ...(failure === 'hash' ? { getBlock: async () => ({ number: 1009n, hash: null }) } : {}),
    } as unknown as PublicClient;
    await assert.rejects(scanMemoHistory(client, { ...base, checkpoint: w.checkpoint() }, { remaining: 1 }, () => {}, w.save));
    assert.equal(w.checkpoint()?.block, '1009'); assert.equal(w.changes.length, 1);
  }
});
await test('failed persistence never returns permission to post', async () => {
  const w = world();
  await assert.rejects(scanMemoHistory(w.client, { ...base, tip: 10n }, { remaining: 1 }, () => {}, async () => { throw Error('disk unavailable'); }), /disk unavailable/);
  assert.equal(w.checkpoint(), undefined);
});
await test('account switch after logs prevents accepting or saving progress', async () => {
  const w = world(); let sameAccount = true;
  const client = { ...w.client, getLogs: async () => { sameAccount = false; return [{ args: { memo: base.memo } }]; } } as unknown as PublicClient;
  await assert.rejects(scanMemoHistory(client, base, { remaining: 1 }, () => { if (!sameAccount) throw Error('account changed'); }, w.save), /account changed/);
  assert.equal(w.changes.length, 0);
});
await test('regressed head or exhausted shared budget performs no history reads', async () => {
  const w = world();
  const client = { getBlock: async () => { throw Error('unexpected read'); }, getLogs: async () => { throw Error('unexpected read'); } } as unknown as PublicClient;
  await assert.rejects(scanMemoHistory(client, { ...base, tip: 9n }, { remaining: 1 }, () => {}, w.save), /not caught up/);
  await assert.rejects(scanMemoHistory(client, { ...base, checkpoint: { block: '5011', hash: hash(5011n) } }, { remaining: 1 }, () => {}, w.save), /not caught up/);
  await assert.rejects(scanMemoHistory(client, base, { remaining: 0 }, () => {}, w.save), /More private-message history/);
  assert.equal(w.changes.length, 0);
});
await test('account switch during checkpoint persistence prevents permission to post', async () => {
  const w = world(); let sameAccount = true;
  await assert.rejects(scanMemoHistory(w.client, { ...base, tip: 10n }, { remaining: 1 }, () => {
    if (!sameAccount) throw Error('account changed');
  }, async e => { await w.save(e); sameAccount = false; }), /account changed/);
  assert.equal(w.checkpoint()?.block, '10');
});
console.log(`memo history: ${tests} scenarios passed; no network calls`);
