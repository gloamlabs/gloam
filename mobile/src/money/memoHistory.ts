import type { Address, Hex, PublicClient } from 'viem';
import type { MemoChange, PaymentPartState } from './paymentRuns';

export const MEMO_HISTORY_RANGES = 8;
const RANGE = 1000n;
export type MemoScanBudget = { remaining: number };
const event = {
  type: 'event', name: 'PaymentMemo', inputs: [
    { name: 'paymentCommitment', type: 'bytes32', indexed: true },
    { name: 'memo', type: 'bytes', indexed: false },
  ],
} as const;

/** A false result permits memo posting only after all history through this
 * call's captured tip was checked. Partial scans throw and persist progress.
 * Checkpoints are anchored to block hashes, not just heights. The RPC remains
 * trusted to return complete logs; this is not a chain-finality proof. */
export async function scanMemoHistory(client: PublicClient, request: {
  board: Address; commitment: Hex; memo: Hex; from: bigint; tip: bigint;
  checkpoint?: PaymentPartState['memoScan'];
}, budget: MemoScanBudget, assertAccount: () => void, save: (event: MemoChange) => Promise<void>): Promise<boolean> {
  assertAccount();
  if (budget.remaining <= 0) throw new Error('More private-message history remains. Resume to continue the saved check.');
  if (request.tip < request.from) throw new Error('Payment notification history has not caught up. Try again later.');
  const blockHash = async (blockNumber: bigint): Promise<Hex> => {
    assertAccount();
    const block = await client.getBlock({ blockNumber });
    assertAccount();
    if (block.number !== blockNumber || !block.hash || !/^0x[0-9a-fA-F]{64}$/.test(block.hash)) throw new Error('Payment notification history is unavailable.');
    return block.hash;
  };
  const matches = (a: Hex, b: Hex) => a.toLowerCase() === b.toLowerCase();
  let checkpoint = request.checkpoint;
  if (checkpoint) {
    if (request.tip < BigInt(checkpoint.block)) throw new Error('Payment notification history has not caught up. Try again later.');
    if (!matches(await blockHash(BigInt(checkpoint.block)), checkpoint.hash)) {
      await save({ kind: 'memo-scan-reset' });
      checkpoint = undefined;
    }
  }
  // Recheck the last covered block, including retries at the same RPC head.
  let at = checkpoint ? BigInt(checkpoint.block) : request.from;
  while (at <= request.tip) {
    if (budget.remaining <= 0) throw new Error('More private-message history remains. Resume to continue the saved check.');
    budget.remaining--;
    const end = at + RANGE - 1n < request.tip ? at + RANGE - 1n : request.tip;
    const before = await blockHash(end);
    const logs = await client.getLogs({ address: request.board, event, strict: true,
      args: { paymentCommitment: request.commitment }, fromBlock: at, toBlock: end });
    assertAccount();
    const after = await blockHash(end);
    // Also check the old prefix: a reorg during this scan must not let a new
    // checkpoint attest to blocks which were checked on a different chain.
    if (!matches(before, after) || (checkpoint && !matches(await blockHash(BigInt(checkpoint.block)), checkpoint.hash))) {
      await save({ kind: 'memo-scan-reset' });
      throw new Error('Payment notification history changed. Resume to check it again.');
    }
    if (logs.some(log => !log.removed && log.args.memo?.toLowerCase() === request.memo.toLowerCase())) return true;
    await save({ kind: 'memo-scan', block: end.toString(), hash: after });
    assertAccount();
    checkpoint = { block: end.toString(), hash: after };
    at = end + 1n;
  }
  return false;
}
