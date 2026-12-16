/** Native encrypted-checkpoint fixture. Public key and simulated blocks/logs only. */
import type { PublicClient, Hex } from 'viem';
import { scanMemoHistory } from '../money/memoHistory';
import { createPaymentRunStore, resumePaymentRun } from '../money/paymentRuns';
import { asyncStorage, type BlobStore } from '../money/vault/notes';
import { paymentFixture } from './paymentFailures';

const hash = (n: bigint) => `0x${n.toString(16).padStart(64, '0')}` as Hex;
export async function checkMemoHistoryRestart(): Promise<string> {
  const native = asyncStorage(), prefix = 'gloam.dev-memo-history.v1:';
  const blobs: BlobStore = { get: k => native.get(prefix + k), set: (k, v) => native.set(prefix + k, v), remove: k => native.remove(prefix + k) };
  const input = paymentFixture();
  const store = createPaymentRunStore(input.account, { get: async () => new Uint8Array(32).fill(75), set: async () => {}, clear: async () => {} }, blobs);
  if (!(await store.list()).length) {
    let run = await store.create(input);
    for (const part of [0, 1]) {
      run = await store.change(run.id, run.revision, { kind: 'landed', part });
      run = await store.change(run.id, run.revision, { kind: 'finalized', part });
      run = await store.change(run.id, run.revision, { kind: 'memo-start', part, block: '100' });
    }
  }
  const ranges: string[] = [];
  const client = {
    getBlock: async ({ blockNumber }: { blockNumber: bigint }) => ({ number: blockNumber, hash: hash(blockNumber) }),
    getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
      ranges.push(`${fromBlock}–${toBlock}`);
      return fromBlock <= 3999n && toBlock >= 3999n ? [{ args: { memo: '0xaabb' } }] : [];
    },
  } as unknown as PublicClient;
  const budget = { remaining: 2 };
  const forbidden = async (): Promise<never> => { throw Error('FAIL: fixture attempted a payment operation'); };
  let paymentAttempt = false;
  let unexpected: unknown;
  const run = await resumePaymentRun(store, input.id, {
    currentAccount: () => input.account, observe: forbidden, backUp: forbidden, finalize: forbidden,
    submit: async () => { paymentAttempt = true; return forbidden(); },
    deliverMemo: async (_r, part, save) => {
      try {
        const found = await scanMemoHistory(client, { board: input.pool, commitment: part.payment.commitment, memo: part.memo,
          from: BigInt(part.memoFromBlock!), tip: 4000n, checkpoint: part.memoScan }, budget, () => {}, save);
        if (!found) throw Error('FAIL: fixture history was not found');
      } catch (error) {
        if (!(error instanceof Error && /More private-message history/.test(error.message))) unexpected = error;
        throw error;
      }
    },
  });
  if (unexpected) throw unexpected;
  if (paymentAttempt || ranges.length > 2) throw Error('FAIL: payment dispatch or scan budget exceeded');
  const pending = run.parts.filter(p => p.memoPending).length;
  const heading = pending ? 'PROGRESS SAVED — restart to continue' : 'PASS — MEMO HISTORY RECOVERED';
  return `${heading}\n${2 - pending} of 2 existing messages found.\nScanned this process: ${ranges.join(', ') || 'none'}.\nSaved checkpoints: ${run.parts.map(p => p.memoScan?.block ?? 'none').join(', ')}.\nZero payment submissions.\nPublic fixture key; no RPC or wallet entries.\n${pending ? 'Terminate and relaunch, then reopen this route.' : 'Both messages recovered across bounded scans.'}`;
}
