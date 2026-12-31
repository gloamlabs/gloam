/**
 * Opening a payment found on the payment-message board (incoming.ts), the way
 * gloam.trade's auto-receive does (app/src/lib/autoReceive.ts): the money engine
 * checks that the code's secret, amount and asset open exactly the commitment
 * the board names, the vault holds it (commitmentSeen, already read) and hasn't
 * seen it spent (isSpent). Only then is it kept as a note, with the web's id
 * (receivedNoteId), so every pass and device saves it as one note.
 *
 * Like on the web, the payer made this note's secret, so it counts in the
 * balance now and is secured (moved to a note only this account knows) by the
 * claim sweep, which comes with private sending. The note is kept in the vault
 * the payment names: a network's new vault, or its old one.
 */
import type { Hex, PublicClient } from 'viem';

import { networkOfNote } from './config';
import { clientFor } from './deposit';
import type { Incoming } from './incoming';
import type { PhoneNote } from './vault/seal';

const spentAbi = [
  { type: 'function', name: 'isSpent', stateMutability: 'view', inputs: [{ name: 'nullifier', type: 'bytes32' }], outputs: [{ type: 'bool' }] },
] as const;

export type OpenEngine = { openNote: (secret: string, amountWei: bigint, asset: string) => Promise<{ commitment: Hex; nullifier: Hex }> };

/**
 * The web's id for a payment that landed here: the same for every pass and device.
 * The payer makes a payment's secret, so its commitment alone names it on one network only.
 */
export const receivedNoteId = (vault: { chainId: number; pool: string }, commitment: string) =>
  `imp-rx-${vault.chainId}-${vault.pool.toLowerCase()}-${commitment.toLowerCase()}`;

/** Whether a note is a payment that landed here, under that id or the one saved before 31 December 2026 (its commitment alone). */
export const isReceivedNote = (n: Pick<PhoneNote, 'id' | 'chainId' | 'pool' | 'commitment'>) =>
  n.id === receivedNoteId(n, n.commitment) || n.id === `imp-rx-${n.commitment.toLowerCase()}`;

const sameWord = (a: string, b: string) => {
  try {
    return BigInt(a) === BigInt(b);
  } catch {
    return false;
  }
};

/**
 * The note for an incoming payment, 'spent' when it was real and has been spent
 * since (the backup keeps no spent notes, so the board is where it still shows),
 * or null when it doesn't check out (no secret, a code that doesn't open the
 * commitment, a zero amount). `wallet` is the Gloam wallet, as the web's `from`.
 * The note is dated when the payment landed, which can be long before now.
 */
export async function openIncomingPayment(
  item: Incoming,
  wallet: string,
  engine: OpenEngine,
  opts: { client?: PublicClient; now?: number } = {},
): Promise<PhoneNote | 'spent' | null> {
  if (!item.secret) return null;
  let amount: bigint;
  try {
    amount = BigInt(item.amountWei);
  } catch {
    return null;
  }
  if (amount <= 0n) return null;
  const opened = await engine.openNote(item.secret, amount, item.asset);
  if (!sameWord(opened.commitment, item.commitment)) return null;
  const net = networkOfNote(item);
  if (!net) return null;
  const client = opts.client ?? clientFor(net);
  const spent = await client.readContract({ address: net.pool, abi: spentAbi, functionName: 'isSpent', args: [opened.nullifier] });
  if (spent) return 'spent';
  const commitment = opened.commitment.toLowerCase();
  const now = opts.now ?? Date.now();
  return {
    id: receivedNoteId(net, commitment),
    chainId: net.chainId,
    pool: net.pool,
    asset: item.asset,
    amountWei: amount.toString(),
    commitment,
    secret: item.secret,
    nullifier: opened.nullifier,
    bound: true,
    scheme: 'poseidon',
    from: wallet,
    createdAt: item.at > 0 && item.at < now ? item.at : now,
    status: 'open',
    source: 'local',
    unfunded: false,
    ...(item.part ? { part: item.part } : {}),
    ...(item.note ? { note: item.note } : {}),
  };
}
