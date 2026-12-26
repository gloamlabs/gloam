/**
 * One amount in parts, as the app's 36 lines: every part gets lines in step with its size
 * (never fewer than one), and stands as tall as it is large.
 */
export type Part = { from: number; to: number };

export function split(parts: readonly number[], lines: number, tall: number): { heights: number[]; parts: Part[] } {
  const total = parts.reduce((t, v) => t + v, 0);
  if (!(total > 0) || parts.length > lines) return { heights: Array.from({ length: lines }, () => 2), parts: parts.map(() => ({ from: -2, to: -2 })) };
  const exact = parts.map((v) => (v / total) * lines);
  const count = exact.map((x) => Math.max(1, Math.floor(x)));
  // What rounding left over goes to whoever is furthest from their due; what it overspent comes off the largest.
  for (let left = lines - count.reduce((t, n) => t + n, 0); left !== 0; left -= Math.sign(left)) {
    const i = left > 0 ? exact.map((x, k) => x - count[k]!).reduce((m, v, k, all) => (v > all[m]! ? k : m), 0) : count.reduce((m, v, k, all) => (v > all[m]! ? k : m), 0);
    count[i]! += Math.sign(left);
  }
  const most = Math.max(...parts);
  const heights: number[] = [];
  const out: Part[] = [];
  parts.forEach((v, i) => {
    out.push({ from: heights.length, to: heights.length + count[i]! - 1 });
    for (let k = 0; k < count[i]!; k++) heights.push(Math.max(10, tall * Math.sqrt(v / most)));
  });
  return { heights, parts: out };
}
