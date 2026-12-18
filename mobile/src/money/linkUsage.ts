// A vault spend is final for a claim link. No recipient identity can be
// inferred from it. Do not turn an RPC failure into an unclaimed balance.
import type { Hex, PublicClient } from 'viem';
import type { BackupNote } from './recovery';

export type Usage = 'open' | 'claimed' | 'taken' | 'pending' | 'unknown';
export const usageLabel: Record<Usage, string> = {
  open: 'Open',
  claimed: 'Used',
  taken: 'Reclaimed',
  pending: 'Pending',
  unknown: 'Unknown',
};

const abi = [
  {
    type: 'function',
    name: 'isSpent',
    stateMutability: 'view',
    inputs: [{ name: 'nullifier', type: 'bytes32' }],
    outputs: [{ type: 'bool' }],
  },
  {
    type: 'function',
    name: 'commitmentSeen',
    stateMutability: 'view',
    inputs: [{ name: 'commitment', type: 'bytes32' }],
    outputs: [{ type: 'bool' }],
  },
] as const;
const field = /^0x(?!0{64}$)[0-9a-f]{64}$/i;
export async function checkUsage(
  note: Pick<BackupNote, 'secured' | 'nullifier' | 'commitment'>,
  pool: Hex,
  client: Pick<PublicClient, 'readContract'>,
): Promise<Usage> {
  if (note.secured) return 'taken';
  if (!note.nullifier || !field.test(note.nullifier) || !field.test(note.commitment)) return 'unknown';
  try {
    const [spent, seen] = await Promise.all([
      client.readContract({ address: pool, abi, functionName: 'isSpent', args: [note.nullifier as Hex] }),
      client
        .readContract({ address: pool, abi, functionName: 'commitmentSeen', args: [note.commitment as Hex] })
        .catch(() => null),
    ]);
    if (spent === true) return 'claimed';
    if (spent !== false) return 'unknown';
    return seen === true ? 'open' : seen === false ? 'pending' : 'unknown';
  } catch {
    return 'unknown';
  }
}
