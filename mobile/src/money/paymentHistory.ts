import type { Move } from '@/data/mock';
import type { BackupNote } from './recovery';
import { paymentPartText, readPaymentPart } from './prover/multiNote.generated';

/** Labels are untrusted: group only within one direction, chain, vault and asset. */
export function groupPaymentMoves(moves: Move[], notes: BackupNote[]): Move[] {
  const byId = new Map(notes.map(n => [n.id, n]));
  const groups = new Map<string, { move: Move; note: BackupNote; index: number; count: number }[]>();
  const out: Move[] = [];
  const commitments = new Set<string>();
  for (const move of moves) {
    const note = byId.get(move.id);
    const part = readPaymentPart(paymentPartText(note?.part));
    if (!note || !part || (move.kind !== 'in' && move.kind !== 'out')) { out.push(move); continue; }
    const identity = `${move.kind}:${note.chainId}:${note.pool?.toLowerCase()}:${note.commitment.toLowerCase()}`;
    if (commitments.has(identity)) continue;
    commitments.add(identity);
    const key = `${move.kind}:${note.chainId}:${note.pool?.toLowerCase()}:${note.asset.toLowerCase()}:${part.id}:${part.count}:${move.to ?? ''}`;
    const group = groups.get(key) ?? [];
    group.push({ move, note, index: part.index, count: part.count }); groups.set(key, group);
  }
  for (const [key, group] of groups) {
    const count = group[0].count;
    const unique = new Set(group.map(x => x.index));
    if (unique.size !== group.length) {
      // Different commitments claiming the same index are not a complete payment.
      for (const { move } of group) out.push({ ...move, parts: { received: unique.size, count, complete: false }, state: 'arriving', eta: 'Conflicting payment part labels' });
      continue;
    }
    const complete = group.length === count && group.every(x => x.move.state !== 'arriving');
    const commonNote = group.every(x => x.move.note === group[0].move.note) ? group[0].move.note : undefined;
    out.push({ ...group[0].move, id: `payment-group:${key}`, usd: group.reduce((sum, x) => sum + x.move.usd, 0),
      at: Math.min(...group.map(x => x.move.at)), note: commonNote,
      parts: { received: unique.size, count, complete }, state: complete ? undefined : 'arriving',
      eta: complete ? undefined : `${unique.size} of ${count} parts ${group[0].move.kind === 'in' ? 'received' : 'confirmed'}` });
  }
  return out.sort((a, b) => b.at - a.at);
}
