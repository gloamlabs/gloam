/**
 * Activity's lines (src/data/days.ts) and a page's split (src/data/split.ts): one line a
 * calendar day, right through the days the clocks change, and shares that add up.
 *
 * Run: npx tsx scripts/selftest-days.mts
 */
process.env.TZ = 'Europe/London'; // has a 23-hour day and a 25-hour one

const { lastDays, dayHeights, nearestDay, startOfDay } = await import('../src/data/days');
const { split } = await import('../src/data/split');
const { LINES } = await import('../src/data/balanceLine');

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) passed++;
  else {
    failed++;
    console.log(`FAIL ${name}`, detail ?? '');
  }
}
const at = (y: number, m: number, d: number, h = 12, min = 0) => new Date(y, m - 1, d, h, min).getTime();

for (const [what, now] of [['winter', at(2026, 12, 26)], ['after the spring change', at(2026, 4, 10)], ['after the autumn change', at(2026, 11, 10)], ['a minute past midnight', at(2026, 12, 26, 0, 1)]] as const) {
  const days = lastDays([], now);
  check(`${what}: 36 days`, days.length === LINES);
  check(`${what}: today is last`, days[LINES - 1]!.start === startOfDay(now));
  check(`${what}: every day starts at midnight`, days.every((d) => d.start === startOfDay(d.start)));
  check(`${what}: no day twice, none skipped`, new Set(days.map((d) => d.start)).size === LINES && days.every((d, i) => i === 0 || Math.round((d.start - days[i - 1]!.start) / 86_400_000) === 1));
}

const now = at(2026, 12, 26);
const m = (d: number, usd: number, more: { hiddenAmount?: boolean } = {}, h = 12) => ({ at: at(2026, 12, d, h), usd, ...more });
{
  const days = lastDays([m(26, 100), m(26, 50, {}, 0), m(25, 40, {}, 23), m(24, 999, { hiddenAmount: true }), { at: at(2026, 10, 1), usd: 5_000 }], now);
  check('payments land on their own day', days[35]!.count === 2 && days[34]!.count === 1 && days[33]!.count === 1);
  check('a day adds up what moved', days[35]!.usd === 150 && days[34]!.usd === 40);
  check('an amount that is hidden is counted and never drawn', days[33]!.usd === 0);
  check('older payments are left out', days.reduce((t, d) => t + d.count, 0) === 4);
  const h = dayHeights(days, 84);
  check('the busiest day is the tallest', h[35] === 84 && h.every((x) => x <= 84));
  check('a quiet day is a tick', h[0] === 4);
  check('a day with a payment is seen', h[33]! >= 14 && h[34]! >= 14);
  check('a tap finds the nearest day with a payment', nearestDay(days, 10) === 33 && nearestDay(days, 34) === 34);
  check('no payment, no day', nearestDay(lastDays([], now), 10) === null);
  check('only hidden amounts still draw', dayHeights(lastDays([m(24, 9, { hiddenAmount: true })], now), 84)[33] === 14);
}
for (const parts of [[2410.5, 1180.12, 23], [1], [1, 1], [1e6, 0.01, 0.01], Array.from({ length: LINES }, (_, i) => i + 1)]) {
  const s = split(parts, LINES, 100);
  check(`split ${parts.length}: every line is given out`, s.heights.length === LINES);
  check(`split ${parts.length}: every part has a line`, s.parts.every((p) => p.to >= p.from));
  check(`split ${parts.length}: in order, no gaps`, s.parts.every((p, i) => p.from === (i ? s.parts[i - 1]!.to + 1 : 0)) && s.parts[parts.length - 1]!.to === LINES - 1);
  check(`split ${parts.length}: nothing taller than it may be`, s.heights.every((x) => x > 0 && x <= 100));
}
check('nothing to split is flat', split([], LINES, 100).heights.every((h) => h === 2) && split([0, 0], LINES, 100).parts.every((p) => p.from === -2));

console.log(`${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
