import assert from 'node:assert/strict';
import { byDay, clockText, comparePublicAddress, dayText, quantityText } from '../src/lib/pairedDisplay';
import type { Entry } from '../src/lib/phoneProtocol';

const today = new Date(2026, 0, 1, 1);
const at = today.getTime();
const previous = at - 2 * 3600_000;
const entry = (id: string, at: number, network = 'Base'): Entry => ({
  id,
  at,
  network,
  symbol: 'USDC',
  quantity: '10',
  kind: 'Deposit',
});
assert.equal(dayText(previous, today), 'Yesterday');
assert.equal(clockText(0), '');
assert.equal(dayText(Number.MAX_SAFE_INTEGER, today), 'Undated');
const rows = [entry('a', previous), entry('b', at), entry('c', at, 'Tempo'), entry('d', 0)];
const sections = byDay(rows, null, today);
assert.deepEqual(
  sections.map((s) => s.title),
  ['Today', 'Yesterday', 'Undated'],
);
assert.deepEqual(
  sections[0].data.map((e) => e.id),
  ['b', 'c'],
);
assert.deepEqual(
  byDay(rows, 'Tempo', today)[0].data.map((e) => e.id),
  ['c'],
);
assert.deepEqual(byDay([], null, today), []);
assert.equal(rows[0].id, 'a');
assert.equal(
  quantityText('1000000000000000000.001234567890123456'),
  '1,000,000,000,000,000,000.001234567890123456',
);
assert.equal(quantityText('0'), '0');
const classic = 'gloamr1.' + 'a'.repeat(122);
const short = 'gloamr3.' + 'b'.repeat(28);
assert.equal(comparePublicAddress([classic], short), 'unknown');
assert.equal(comparePublicAddress([short], short + ' '), 'match');
assert.equal(comparePublicAddress([short], short.slice(0, -1) + 'B'), 'different');
assert.equal(comparePublicAddress([short], 'gloamr3.'), 'invalid');
const large = Array.from({ length: 5000 }, (_, i) => entry(String(i), at - i * 3600000));
assert.equal(byDay(large, null, today).flatMap((group) => group.data).length, large.length);
console.log(
  'Paired display checks passed, including 5,000 rows, precision, network filtering, dates and address comparison.',
);
