// Copied from app/src/lib/stellarPrivate/selection.ts by scripts/vendor-stellar.mjs. Edit it there.
import type { Note } from "./note.js";

// Prefer one note. Otherwise find the pair with the least change in one
// ascending/descending pass. Never merge assets or spend the same note twice.
export function selectNotes(notes: readonly Note[], asset: string, amount: bigint): Note[] {
  const seen = new Set<bigint>();
  const sorted = notes.filter(n => {
    if (n.asset !== asset || seen.has(n.nullifier)) return false;
    seen.add(n.nullifier);
    return true;
  }).sort((a, b) => a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : 0);
  const single = sorted.find(n => n.amount >= amount);
  if (single) return [single];
  let low = 0, high = sorted.length - 1, best: Note[] = [], sum = 0n;
  while (low < high) {
    const a = sorted[low]!, b = sorted[high]!;
    const total = a.amount + b.amount;
    if (total < amount) { low++; continue; }
    if (!best.length || total < sum) { best = [a, b]; sum = total; }
    if (total === amount) break;
    high--;
  }
  return best;
}

export function maximum(notes: readonly Note[]) {
  let first = 0n, second = 0n;
  for (const { amount } of notes) {
    if (amount > first) { second = first; first = amount; }
    else if (amount > second) second = amount;
  }
  return first + second;
}
