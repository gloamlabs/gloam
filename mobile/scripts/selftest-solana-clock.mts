/**
 * The slot clock (src/money/chains/solanaClock.ts): when a Solana slot happened,
 * worked out on the phone without asking a node about any transaction.
 *
 *  - a slot the build has reads its own time; one between two points lies on
 *    the line between them, within minutes of Solana's own time
 *  - past the last point it runs on at the last day's rate; a point the phone
 *    saw pulls a slot near it to that point
 *  - a point that doesn't fit the build (a phone clock set wrong) isn't kept;
 *    points a newer reading contradicts go; close points are one; old points
 *    are thinned; the list is capped
 *  - storage text that isn't a list of points reads as none
 *
 * Run: npx tsx scripts/selftest-solana-clock.mts
 */
import assert from 'node:assert/strict';

import { BUILT_POINTS, KEEP_POINTS, parsePoints, slotTime, withPoint, type ClockPoint } from '../src/money/chains/solanaClock.ts';

let n = 0;
const ok = (name: string, f: () => void) => {
  f();
  n++;
  console.log(`ok  ${name}`);
};

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const last = BUILT_POINTS[BUILT_POINTS.length - 1]!;
const first = BUILT_POINTS[0]!;

ok('the build points run on in slot and time', () => {
  for (let i = 1; i < BUILT_POINTS.length; i++) {
    const [s0, t0] = BUILT_POINTS[i - 1]!;
    const [s1, t1] = BUILT_POINTS[i]!;
    assert.ok(s1 > s0 && t1 > t0);
    const rate = (t1 - t0) / 1000 / (s1 - s0);
    assert.ok(rate > 0.2 && rate < 0.23, `rate ${rate}`);
  }
});

ok('a slot the build has reads its own time', () => {
  for (const [s, t] of BUILT_POINTS) assert.equal(slotTime(s), t);
});

ok('a slot between two points lies on the line between them', () => {
  const [s0, t0] = BUILT_POINTS[5]!;
  const [s1, t1] = BUILT_POINTS[6]!;
  assert.equal(slotTime((s0 + s1) / 2), Math.round((t0 + t1) / 2));
  // Solana's own times (getBlockTime, read 21 December 2026) for slots between points: within ten minutes.
  for (const [slot, secs] of [
    [474278155, 1795724060],
    [483278155, 1797656448],
    [467000000, 1794159127],
  ] as const) {
    const off = Math.abs(slotTime(slot) - secs * 1000);
    assert.ok(off < 10 * MIN, `slot ${slot} off by ${Math.round(off / MIN)} min`);
  }
});

ok('past the last point it runs on at the last day’s rate', () => {
  const day = slotTime(last[0] + 400_000) - last[1];
  // 400,000 slots at about 0.2165 s
  assert.ok(Math.abs(day - 400_000 * 216.5) < 30 * MIN, `${day}`);
  // before the first, at the first day's rate
  assert.ok(slotTime(first[0] - 100_000) < first[1]);
});

ok('a point the phone saw pulls a slot near it to that point', () => {
  const seen: ClockPoint = [last[0] + 1_000_000, last[1] + 1_000_000 * 220];
  assert.equal(slotTime(seen[0], [seen]), seen[1]);
  const mid = slotTime(last[0] + 500_000, [seen]);
  assert.equal(mid, Math.round(last[1] + 500_000 * 220));
  // and past it, the rate between it and the build
  assert.ok(slotTime(seen[0] + 10_000, [seen]) > seen[1]);
});

ok('a phone point that does not fit the build is not kept', () => {
  const now = last[1] + 3 * DAY;
  const slot = last[0] + Math.round((3 * DAY) / 216);
  assert.equal(withPoint([], [slot, now], now).length, 1);
  // a clock five years ahead: 0.0x s per slot is out of reach
  assert.deepEqual(withPoint([], [slot, now + 5 * 365 * DAY], now), []);
  // a clock behind the build
  assert.deepEqual(withPoint([], [slot, last[1] - DAY], now), []);
  // not a point at all
  assert.deepEqual(withPoint([], [Number.NaN, now] as unknown as ClockPoint, now), []);
});

ok('points a newer reading contradicts go; close points are one', () => {
  const now = last[1] + 5 * DAY;
  const a: ClockPoint = [last[0] + 1_000_000, last[1] + 1_000_000 * 216];
  // a point later in slots but earlier in time than `b` (the clock was set back since)
  const wrong: ClockPoint = [last[0] + 1_500_000, last[1] + 1_000];
  const b: ClockPoint = [last[0] + 1_400_000, last[1] + 1_400_000 * 216];
  let list = withPoint([], a, now);
  list = [...list, wrong];
  list = withPoint(list, b, now);
  assert.deepEqual(list, [a, b]);
  // five minutes after b: one point
  const c: ClockPoint = [b[0] + 1400, b[1] + 5 * MIN];
  assert.deepEqual(withPoint(list, c, now), [a, b]);
});

ok('old points are thinned to one per six hours, and the list is capped', () => {
  const now = last[1] + 40 * DAY;
  let list: ClockPoint[] = [];
  // every 20 minutes for ten days, starting 30 days ago
  const start = now - 30 * DAY;
  for (let t = start; t < start + 10 * DAY; t += 20 * MIN) {
    list = withPoint(list, [last[0] + Math.round((t - last[1]) / 216), t], now);
  }
  assert.ok(list.length <= 41 && list.length >= 39, `${list.length}`);
  // recent points stay every 20 minutes, up to the cap
  let recent: ClockPoint[] = [];
  for (let t = now - 2 * DAY + HOUR; t < now; t += 11 * MIN) {
    recent = withPoint(recent, [last[0] + Math.round((t - last[1]) / 216), t], now);
  }
  assert.ok(recent.length > 200);
  let many: ClockPoint[] = [];
  for (let i = 0; i < KEEP_POINTS + 50; i++) {
    const t = now - 2 * DAY + 10 * MIN + i * (11 * MIN) / 4;
    many = [...many, [last[0] + Math.round((t - last[1]) / 216), t]];
  }
  assert.ok(withPoint(many, [last[0] + Math.round((now - last[1]) / 216), now], now).length <= KEEP_POINTS);
});

ok('storage text that is not a list of points reads as none', () => {
  assert.deepEqual(parsePoints(null), []);
  assert.deepEqual(parsePoints('not json'), []);
  assert.deepEqual(parsePoints('{"a":1}'), []);
  assert.deepEqual(parsePoints('[[2,1],[1,"x"],[0,5],[1,1]]'), [
    [1, 1],
    [2, 1],
  ]);
});

console.log(`selftest-solana-clock: ${n} checks passed`);
